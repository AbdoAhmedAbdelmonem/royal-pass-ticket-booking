"""Cross-platform TCP Load Balancer for the 3-node CockroachDB cluster.

Mirrors load_balancer/haproxy.cfg on Windows/macOS/Linux without external binaries:
- Listens on TCP 127.0.0.1:26250 (PostgreSQL wire protocol pass-through)
- Polls CockroachDB /health?ready=1 on HTTP ports 8080, 8081, 8082
- Routes connections round-robin across ready nodes with automatic failover
- Serves a live HTML stats dashboard for browsers and JSON stats for APIs on http://127.0.0.1:8088/stats (plus /stats.json and /health)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import signal
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

STATS_HTML_PATH = Path(__file__).with_name("stats.html")


@dataclass
class BackendNode:
    """Represents one CockroachDB node managed by the load balancer."""

    node_id: int
    name: str
    host: str
    sql_port: int
    http_port: int
    healthy: bool = False
    active_connections: int = 0
    total_connections: int = 0
    failed_connections: int = 0
    bytes_sent: int = 0
    bytes_recv: int = 0
    last_checked_at: float = 0.0
    last_error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "node_id": self.node_id,
            "name": self.name,
            "sql_addr": f"{self.host}:{self.sql_port}",
            "http_addr": f"{self.host}:{self.http_port}",
            "healthy": self.healthy,
            "active_connections": self.active_connections,
            "total_connections": self.total_connections,
            "failed_connections": self.failed_connections,
            "bytes_sent": self.bytes_sent,
            "bytes_recv": self.bytes_recv,
            "last_checked_at": self.last_checked_at,
            "last_error": self.last_error,
        }


@dataclass
class LoadBalancerState:
    listen_host: str
    sql_port: int
    stats_port: int
    started_at: float = field(default_factory=time.time)
    rr_cursor: int = 0
    total_routed: int = 0
    total_failovers: int = 0
    recent_routes: deque[dict[str, Any]] = field(default_factory=lambda: deque(maxlen=40))
    backends: list[BackendNode] = field(default_factory=list)

    def candidate_order(self) -> list[BackendNode]:
        """Return healthy backends ordered round-robin starting at rr_cursor."""
        n = len(self.backends)
        if n == 0:
            return []
        start = self.rr_cursor % n
        ordered = [self.backends[(start + i) % n] for i in range(n)]
        healthy = [b for b in ordered if b.healthy]
        unhealthy = [b for b in ordered if not b.healthy]
        self.rr_cursor = (self.rr_cursor + 1) % n
        return healthy if healthy else unhealthy

    def peek_next_node_id(self) -> int | None:
        """Return the next backend node_id to be selected without mutating rr_cursor."""
        n = len(self.backends)
        if n == 0:
            return None
        start = self.rr_cursor % n
        ordered = [self.backends[(start + i) % n] for i in range(n)]
        healthy = [b for b in ordered if b.healthy]
        chosen = healthy[0] if healthy else ordered[0]
        return chosen.node_id

    def to_dict(self) -> dict[str, Any]:
        healthy_count = sum(1 for b in self.backends if b.healthy)
        return {
            "ok": True,
            "algorithm": "roundrobin",
            "listen_addr": f"{self.listen_host}:{self.sql_port}",
            "stats_addr": f"http://{self.listen_host}:{self.stats_port}/stats",
            "uptime_seconds": round(time.time() - self.started_at, 1),
            "healthy_nodes": healthy_count,
            "total_nodes": len(self.backends),
            "next_node_id": self.peek_next_node_id(),
            "total_routed": self.total_routed,
            "total_failovers": self.total_failovers,
            "backends": [b.to_dict() for b in self.backends],
            "recent_routes": list(self.recent_routes),
        }


async def check_backend_health(node: BackendNode) -> None:
    """Perform CockroachDB HTTP /health?ready=1 check (matching HAProxy option httpchk)."""
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(node.host, node.http_port),
            timeout=1.0,
        )
        req = (
            f"GET /health?ready=1 HTTP/1.1\r\n"
            f"Host: {node.host}:{node.http_port}\r\n"
            f"Connection: close\r\n\r\n"
        ).encode("ascii")
        writer.write(req)
        await writer.drain()
        status_line = await asyncio.wait_for(reader.readline(), timeout=1.0)
        writer.close()
        try:
            await writer.wait_closed()
        except Exception:
            pass
        decoded = status_line.decode("ascii", errors="replace").strip()
        node.healthy = " 200 " in decoded
        node.last_error = None if node.healthy else decoded
    except Exception as exc:
        node.healthy = False
        node.last_error = str(exc) or exc.__class__.__name__
    finally:
        node.last_checked_at = time.time()


async def health_monitor_loop(state: LoadBalancerState, interval: float = 1.0) -> None:
    while True:
        await asyncio.gather(*(check_backend_health(b) for b in state.backends))
        await asyncio.sleep(interval)


async def pipe_stream(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    node: BackendNode,
    is_outbound: bool,
) -> None:
    try:
        while True:
            chunk = await reader.read(65536)
            if not chunk:
                break
            writer.write(chunk)
            await writer.drain()
            if is_outbound:
                node.bytes_sent += len(chunk)
            else:
                node.bytes_recv += len(chunk)
    except (ConnectionResetError, BrokenPipeError, asyncio.CancelledError):
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def handle_sql_client(
    client_reader: asyncio.StreamReader,
    client_writer: asyncio.StreamWriter,
    state: LoadBalancerState,
) -> None:
    candidates = state.candidate_order()
    backend_reader: asyncio.StreamReader | None = None
    backend_writer: asyncio.StreamWriter | None = None
    chosen: BackendNode | None = None

    for idx, candidate in enumerate(candidates):
        try:
            backend_reader, backend_writer = await asyncio.wait_for(
                asyncio.open_connection(candidate.host, candidate.sql_port),
                timeout=2.0,
            )
            chosen = candidate
            if idx > 0:
                state.total_failovers += 1
            break
        except Exception as exc:
            candidate.healthy = False
            candidate.failed_connections += 1
            candidate.last_error = str(exc) or exc.__class__.__name__

    if chosen is None or backend_reader is None or backend_writer is None:
        client_writer.close()
        return

    chosen.healthy = True
    chosen.active_connections += 1
    chosen.total_connections += 1
    state.total_routed += 1
    state.recent_routes.appendleft(
        {
            "timestamp": round(time.time(), 3),
            "node_id": chosen.node_id,
            "sql_addr": f"{chosen.host}:{chosen.sql_port}",
        }
    )

    try:
        await asyncio.gather(
            pipe_stream(client_reader, backend_writer, chosen, is_outbound=True),
            pipe_stream(backend_reader, client_writer, chosen, is_outbound=False),
        )
    finally:
        chosen.active_connections = max(0, chosen.active_connections - 1)
        for writer in (client_writer, backend_writer):
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass


async def handle_stats_client(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    state: LoadBalancerState,
) -> None:
    try:
        request_line = await asyncio.wait_for(reader.readline(), timeout=2.0)
        req_headers: dict[str, str] = {}
        while True:
            hdr = await asyncio.wait_for(reader.readline(), timeout=2.0)
            if not hdr or hdr in (b"\r\n", b"\n"):
                break
            decoded_hdr = hdr.decode("latin1", errors="replace").strip()
            if ":" in decoded_hdr:
                k, v = decoded_hdr.split(":", 1)
                req_headers[k.strip().lower()] = v.strip()

        parts = request_line.decode("ascii", errors="replace").split(" ")
        target = parts[1] if len(parts) > 1 else "/"
        split = urlsplit(target)
        path = split.path or "/"
        query = parse_qs(split.query)
        fmt = (query.get("format", [""])[0] or "").lower()
        accept = req_headers.get("accept", "").lower()

        wants_html = (
            fmt == "html"
            or (
                fmt != "json"
                and path in ("/", "/stats")
                and "text/html" in accept
            )
        )

        if path == "/health":
            healthy_cnt = sum(1 for b in state.backends if b.healthy)
            status_code = "200 OK" if healthy_cnt > 0 else "503 Service Unavailable"
            body = json.dumps({"ok": healthy_cnt > 0, "healthy_nodes": healthy_cnt}).encode("utf-8")
            content_type = "application/json; charset=utf-8"
        elif wants_html and STATS_HTML_PATH.exists():
            status_code = "200 OK"
            body = STATS_HTML_PATH.read_bytes()
            content_type = "text/html; charset=utf-8"
        else:
            status_code = "200 OK"
            body = json.dumps(state.to_dict()).encode("utf-8")
            content_type = "application/json; charset=utf-8"

        headers = (
            f"HTTP/1.1 {status_code}\r\n"
            f"Content-Type: {content_type}\r\n"
            f"Access-Control-Allow-Origin: *\r\n"
            f"Cache-Control: no-store\r\n"
            f"Content-Length: {len(body)}\r\n"
            f"Connection: close\r\n\r\n"
        ).encode("ascii")
        writer.write(headers + body)
        await writer.drain()
    except Exception:
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def run_load_balancer(host: str, sql_port: int, stats_port: int) -> None:
    backends = [
        BackendNode(node_id=1, name="cockroach1", host="127.0.0.1", sql_port=26257, http_port=8080),
        BackendNode(node_id=2, name="cockroach2", host="127.0.0.1", sql_port=26258, http_port=8081),
        BackendNode(node_id=3, name="cockroach3", host="127.0.0.1", sql_port=26259, http_port=8082),
    ]
    state = LoadBalancerState(listen_host=host, sql_port=sql_port, stats_port=stats_port, backends=backends)
    await asyncio.gather(*(check_backend_health(b) for b in state.backends))

    sql_server = await asyncio.start_server(
        lambda r, w: handle_sql_client(r, w, state),
        host,
        sql_port,
        backlog=256,
    )
    stats_server = await asyncio.start_server(
        lambda r, w: handle_stats_client(r, w, state),
        host,
        stats_port,
        backlog=64,
    )
    monitor_task = asyncio.create_task(health_monitor_loop(state, interval=1.0))

    print(
        f"CockroachDB TCP Load Balancer listening on {host}:{sql_port} "
        f"(round-robin -> 26257, 26258, 26259) | Stats: http://{host}:{stats_port}/stats",
        flush=True,
    )

    try:
        async with sql_server, stats_server:
            await asyncio.gather(sql_server.serve_forever(), stats_server.serve_forever())
    except asyncio.CancelledError:
        pass
    finally:
        monitor_task.cancel()


def main() -> None:
    parser = argparse.ArgumentParser(description="CockroachDB Round-Robin TCP Load Balancer")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--sql-port", type=int, default=26250)
    parser.add_argument("--stats-port", type=int, default=8088)
    args = parser.parse_args()

    try:
        asyncio.run(run_load_balancer(args.host, args.sql_port, args.stats_port))
    except KeyboardInterrupt:
        print("\nLoad balancer stopped.")


if __name__ == "__main__":
    main()
