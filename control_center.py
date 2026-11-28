"""Mission Control orchestrator for the Distributed Ticket Booking stack.

Provides a single-click HTTP API + control-center.html UI to start, stop,
restart, monitor, and test:
- 3 CockroachDB nodes (:26257, :26258, :26259)
- TCP Load Balancer (:26250 / stats :8088)
- Python psycopg3 REST Backend (:8090)
- PostgreSQL/CockroachDB Dashboard (:5050)
- Next.js M3 Web Application (:3000)
- Schema migration, load/contention tests, and failover tests
"""

from __future__ import annotations

import argparse
import collections
import concurrent.futures
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

PROJECT_DIR = Path(__file__).resolve().parent
HOME_DIR = Path.home()
VENV_PYTHON = PROJECT_DIR / ".venv" / "Scripts" / "python.exe"
PYTHON_EXE = str(VENV_PYTHON if VENV_PYTHON.exists() else Path(sys.executable))
COCKROACH_EXE = shutil.which("cockroach") or r"C:\cockroach\cockroach.exe"
NPM_EXE = shutil.which("npm.cmd") or shutil.which("npm") or "npm.cmd"
CONTROL_HTML = PROJECT_DIR / "control-center.html"


@dataclass
class ServiceSpec:
    id: str
    name: str
    group: str
    role: str
    cmd: list[str]
    cwd: Path
    port: int
    http_check_url: str | None = None
    open_url: str | None = None
    secondary_urls: list[dict[str, str]] = field(default_factory=list)


@dataclass
class ManagedRuntime:
    proc: subprocess.Popen[str] | None = None
    logs: collections.deque[str] = field(default_factory=lambda: collections.deque(maxlen=300))
    last_started_at: float | None = None
    last_error: str | None = None


def build_services() -> dict[str, ServiceSpec]:
    join_arg = "--join=localhost:26257,localhost:26258,localhost:26259"
    web_dir = PROJECT_DIR / "web"
    next_ready = (web_dir / ".next" / "BUILD_ID").exists()
    next_cmd = (
        [NPM_EXE, "run", "start", "--", "--port", "3000", "--hostname", "127.0.0.1"]
        if next_ready
        else [NPM_EXE, "run", "dev", "--", "--port", "3000", "--hostname", "127.0.0.1"]
    )

    specs = [
        ServiceSpec(
            id="node1",
            name="CockroachDB Node 1",
            group="cluster",
            role="SQL :26257 • Admin :8080",
            cmd=[
                COCKROACH_EXE,
                "start",
                "--insecure",
                f"--store={HOME_DIR / 'node1'}",
                "--listen-addr=localhost:26257",
                "--http-addr=localhost:8080",
                join_arg,
            ],
            cwd=HOME_DIR,
            port=26257,
            http_check_url="http://127.0.0.1:8080/health?ready=1",
            open_url="http://localhost:8080",
        ),
        ServiceSpec(
            id="node2",
            name="CockroachDB Node 2",
            group="cluster",
            role="SQL :26258 • Admin :8081",
            cmd=[
                COCKROACH_EXE,
                "start",
                "--insecure",
                f"--store={HOME_DIR / 'node2'}",
                "--listen-addr=localhost:26258",
                "--http-addr=localhost:8081",
                join_arg,
            ],
            cwd=HOME_DIR,
            port=26258,
            http_check_url="http://127.0.0.1:8081/health?ready=1",
            open_url="http://localhost:8081",
        ),
        ServiceSpec(
            id="node3",
            name="CockroachDB Node 3",
            group="cluster",
            role="SQL :26259 • Admin :8082",
            cmd=[
                COCKROACH_EXE,
                "start",
                "--insecure",
                f"--store={HOME_DIR / 'node3'}",
                "--listen-addr=localhost:26259",
                "--http-addr=localhost:8082",
                join_arg,
            ],
            cwd=HOME_DIR,
            port=26259,
            http_check_url="http://127.0.0.1:8082/health?ready=1",
            open_url="http://localhost:8082",
        ),
        ServiceSpec(
            id="loadbalancer",
            name="TCP Load Balancer",
            group="cluster",
            role="Round-Robin :26250 • Stats :8088",
            cmd=[
                PYTHON_EXE,
                str(PROJECT_DIR / "load_balancer" / "lb_proxy.py"),
                "--host",
                "127.0.0.1",
                "--sql-port",
                "26250",
                "--stats-port",
                "8088",
            ],
            cwd=PROJECT_DIR,
            port=26250,
            http_check_url="http://127.0.0.1:8088/health",
            open_url="http://127.0.0.1:8088/stats",
        ),
        ServiceSpec(
            id="nextjs",
            name="Royal Pass Next.js App",
            group="apps",
            role="M3 Ticket Booking UI • :3000",
            cmd=next_cmd,
            cwd=web_dir,
            port=3000,
            http_check_url="http://127.0.0.1:3000/api/events",
            open_url="http://127.0.0.1:3000",
            secondary_urls=[
                {"label": "Passes", "url": "http://127.0.0.1:3000/bookings"},
                {"label": "Cluster Lab", "url": "http://127.0.0.1:3000/cluster"},
            ],
        ),
        ServiceSpec(
            id="backend",
            name="Python psycopg3 API",
            group="apps",
            role="Resilient REST Service • :8090",
            cmd=[
                PYTHON_EXE,
                str(PROJECT_DIR / "backend" / "server.py"),
                "--host",
                "127.0.0.1",
                "--port",
                "8090",
            ],
            cwd=PROJECT_DIR,
            port=8090,
            http_check_url="http://127.0.0.1:8090/api/events",
            open_url="http://127.0.0.1:8090/api/events",
        ),
        ServiceSpec(
            id="dashboard",
            name="SQL Web Dashboard",
            group="apps",
            role="pgAdmin-style Inspector • :5050",
            cmd=[
                PYTHON_EXE,
                str(PROJECT_DIR / "db_dashboard.py"),
                "--host",
                "127.0.0.1",
                "--port",
                "5050",
            ],
            cwd=PROJECT_DIR,
            port=5050,
            http_check_url="http://127.0.0.1:5050/api/health",
            open_url="http://127.0.0.1:5050",
        ),
    ]
    return {s.id: s for s in specs}


SERVICES = build_services()
RUNTIMES: dict[str, ManagedRuntime] = {sid: ManagedRuntime() for sid in SERVICES}
TASK_LOGS: collections.deque[str] = collections.deque(maxlen=400)
TASK_RUNNING = False
LOCK = threading.Lock()


def is_port_open(port: int, timeout: float = 0.25) -> bool:
    for host in ("127.0.0.1", "::1"):
        family = socket.AF_INET6 if ":" in host else socket.AF_INET
        try:
            with socket.socket(family, socket.SOCK_STREAM) as sock:
                sock.settimeout(timeout)
                if sock.connect_ex((host, port)) == 0:
                    return True
        except OSError:
            continue
    return False


def check_http_ok(url: str | None) -> bool | None:
    if not url:
        return None
    try:
        with urllib.request.urlopen(url, timeout=0.6) as resp:
            return 200 <= resp.status < 400
    except Exception:
        return False


def append_log(runtime: ManagedRuntime, line: str) -> None:
    stamp = time.strftime("%H:%M:%S")
    runtime.logs.append(f"[{stamp}] {line.rstrip()}")


def stream_pipe(runtime: ManagedRuntime, proc: subprocess.Popen[str]) -> None:
    assert proc.stdout is not None
    try:
        for line in proc.stdout:
            append_log(runtime, line)
    except Exception:
        pass


def get_listening_pid_map() -> dict[int, list[int]]:
    """Collect listening TCP port -> PID mapping once via netstat (~40ms on Windows)."""
    pid_map: dict[int, list[int]] = collections.defaultdict(list)
    if os.name != "nt":
        return pid_map
    res = subprocess.run(
        ["netstat", "-ano"],
        capture_output=True,
        text=True,
        timeout=4,
    )
    for line in res.stdout.splitlines():
        parts = line.split()
        if len(parts) >= 5 and parts[0].startswith("TCP") and parts[3].upper() == "LISTENING":
            addr = parts[1]
            pid_str = parts[4]
            port_str = addr.rsplit(":", 1)[-1]
            if port_str.isdigit() and pid_str.isdigit():
                port = int(port_str)
                pid = int(pid_str)
                if pid not in pid_map[port]:
                    pid_map[port].append(pid)
    return pid_map


def get_listening_pids(port: int) -> list[int]:
    """Find PIDs listening on a TCP port on Windows."""
    return get_listening_pid_map().get(port, [])


def kill_pid_tree(pid: int) -> None:
    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/PID", str(pid), "/T", "/F"],
            capture_output=True,
            text=True,
            timeout=6,
        )
    else:
        os.kill(pid, 15)


def start_service(service_id: str) -> dict[str, Any]:
    if service_id not in SERVICES:
        raise ValueError(f"Unknown service: {service_id}")
    spec = SERVICES[service_id]
    rt = RUNTIMES[service_id]

    with LOCK:
        if is_port_open(spec.port):
            append_log(rt, f"{spec.name} is already listening on :{spec.port}.")
            return service_status(service_id)

        if rt.proc is not None and rt.proc.poll() is None:
            return service_status(service_id)

        if service_id == "nextjs" and not (spec.cwd / ".next" / "BUILD_ID").exists():
            spec.cmd = [NPM_EXE, "run", "dev", "--", "--port", "3000", "--hostname", "127.0.0.1"]

        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"
        creation_flags = subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0

        rt.last_error = None
        append_log(rt, f"Starting: {' '.join(spec.cmd)} (cwd={spec.cwd})")
        proc = subprocess.Popen(
            spec.cmd,
            cwd=str(spec.cwd),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=env,
            creationflags=creation_flags,
        )
        rt.proc = proc
        rt.last_started_at = time.time()
        threading.Thread(target=stream_pipe, args=(rt, proc), daemon=True).start()

    # Wait briefly so status reflects fast startups accurately.
    deadline = time.time() + (4.5 if service_id == "nextjs" else 2.5)
    while time.time() < deadline:
        if is_port_open(spec.port):
            break
        if rt.proc and rt.proc.poll() is not None:
            rt.last_error = f"Exited early with code {rt.proc.returncode}"
            append_log(rt, rt.last_error)
            break
        time.sleep(0.2)

    return service_status(service_id)


def stop_service(service_id: str) -> dict[str, Any]:
    if service_id not in SERVICES:
        raise ValueError(f"Unknown service: {service_id}")
    spec = SERVICES[service_id]
    rt = RUNTIMES[service_id]

    with LOCK:
        append_log(rt, f"Stopping {spec.name} (:{spec.port})...")
        if rt.proc is not None and rt.proc.poll() is None:
            kill_pid_tree(rt.proc.pid)
        rt.proc = None

        # Also terminate external processes listening on the target port (e.g. user-started nodes).
        for pid in get_listening_pids(spec.port):
            if pid != os.getpid():
                kill_pid_tree(pid)

    deadline = time.time() + 3.0
    while time.time() < deadline and is_port_open(spec.port):
        time.sleep(0.15)

    append_log(rt, f"{spec.name} stopped.")
    return service_status(service_id)


def restart_service(service_id: str) -> dict[str, Any]:
    stop_service(service_id)
    time.sleep(0.3)
    return start_service(service_id)


def service_status(service_id: str, pid_map: dict[int, list[int]] | None = None) -> dict[str, Any]:
    spec = SERVICES[service_id]
    rt = RUNTIMES[service_id]
    port_up = is_port_open(spec.port)
    managed_alive = rt.proc is not None and rt.proc.poll() is None
    http_ok = check_http_ok(spec.http_check_url) if port_up else False

    pid = rt.proc.pid if managed_alive and rt.proc else None
    if port_up and pid is None:
        pids = (pid_map.get(spec.port, []) if pid_map is not None else get_listening_pids(spec.port))
        pid = pids[0] if pids else None

    return {
        "id": spec.id,
        "name": spec.name,
        "group": spec.group,
        "role": spec.role,
        "port": spec.port,
        "running": port_up,
        "managed": managed_alive,
        "http_healthy": http_ok,
        "pid": pid,
        "open_url": spec.open_url,
        "secondary_urls": spec.secondary_urls,
        "last_error": rt.last_error,
        "logs": list(rt.logs)[-45:],
    }


def start_all_stack() -> dict[str, Any]:
    # 1. Start database cluster nodes first
    for nid in ("node1", "node2", "node3"):
        start_service(nid)
    # Wait briefly until at least 2 nodes are live for quorum
    deadline = time.time() + 8.0
    while time.time() < deadline:
        live = sum(1 for nid in ("node1", "node2", "node3") if is_port_open(SERVICES[nid].port))
        if live == 3:
            break
        time.sleep(0.25)

    # 2. Start Load Balancer, then apps
    start_service("loadbalancer")
    time.sleep(0.4)
    for app_id in ("backend", "dashboard", "nextjs"):
        start_service(app_id)
    return collect_full_status()


def stop_all_stack(include_nodes: bool = True) -> dict[str, Any]:
    for sid in ("nextjs", "dashboard", "backend", "loadbalancer"):
        stop_service(sid)
    if include_nodes:
        for nid in ("node3", "node2", "node1"):
            stop_service(nid)
    return collect_full_status()


def run_project_task(task_name: str) -> dict[str, Any]:
    global TASK_RUNNING
    commands: dict[str, tuple[list[str], Path, str]] = {
        "migrate": (
            [PYTHON_EXE, str(PROJECT_DIR / "db" / "migrate_and_seed.py")],
            PROJECT_DIR,
            "Schema Hardening & Sample Seeding",
        ),
        "load_test": (
            [PYTHON_EXE, str(PROJECT_DIR / "tests" / "load_test.py")],
            PROJECT_DIR,
            "Concurrent Insertions, 25-Worker Contention & Idempotency Storm",
        ),
        "failover_test": (
            [PYTHON_EXE, str(PROJECT_DIR / "tests" / "failover_test.py")],
            PROJECT_DIR,
            "Automated Multi-Endpoint Connection Failover Test",
        ),
        "cli_cluster": (
            [PYTHON_EXE, str(PROJECT_DIR / "backend" / "cli.py"), "cluster"],
            PROJECT_DIR,
            "Python psycopg3 CLI Cluster Inspection",
        ),
        "build_web": (
            [NPM_EXE, "run", "build"],
            PROJECT_DIR / "web",
            "Next.js Production Build",
        ),
    }

    if task_name not in commands:
        raise ValueError(f"Unknown task: {task_name}")

    cmd, cwd, label = commands[task_name]
    TASK_RUNNING = True
    TASK_LOGS.append(f"\n=== [{time.strftime('%H:%M:%S')}] Running: {label} ===")
    t0 = time.perf_counter()
    try:
        res = subprocess.run(
            cmd,
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )
        out = (res.stdout or "") + ("\n" + res.stderr if res.stderr else "")
        for line in out.strip().splitlines():
            TASK_LOGS.append(line)
        duration_ms = round((time.perf_counter() - t0) * 1000, 1)
        TASK_LOGS.append(f"=== Finished exit={res.returncode} ({duration_ms} ms) ===")
        return {
            "ok": res.returncode == 0,
            "task": task_name,
            "label": label,
            "exit_code": res.returncode,
            "duration_ms": duration_ms,
            "output": out.strip(),
            "task_logs": list(TASK_LOGS),
        }
    finally:
        TASK_RUNNING = False


def collect_full_status() -> dict[str, Any]:
    pid_map = get_listening_pid_map()
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(SERVICES)) as pool:
        services = list(pool.map(lambda sid: service_status(sid, pid_map), SERVICES.keys()))
    lb_stats = None
    try:
        with urllib.request.urlopen("http://127.0.0.1:8088/stats", timeout=0.6) as resp:
            lb_stats = json.loads(resp.read().decode("utf-8"))
    except Exception:
        lb_stats = None

    return {
        "ok": True,
        "project_dir": str(PROJECT_DIR),
        "services": services,
        "load_balancer": lb_stats,
        "task_running": TASK_RUNNING,
        "task_logs": list(TASK_LOGS)[-120:],
    }


class ControlCenterHandler(BaseHTTPRequestHandler):
    server_version = "DDBMissionControl/1.0"

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, payload: dict[str, Any], status: int = HTTPStatus.OK) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        return json.loads(self.rfile.read(length).decode("utf-8")) if length > 0 else {}

    def log_message(self, format: str, *args: Any) -> None:
        if os.environ.get("CONTROL_VERBOSE"):
            super().log_message(format, *args)

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._cors()
        self.end_headers()

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path in ("/", "/control-center.html", "/index.html"):
            if not CONTROL_HTML.exists():
                self._send_json({"ok": False, "error": "control-center.html missing"}, HTTPStatus.NOT_FOUND)
                return
            html = CONTROL_HTML.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)
            return

        if path == "/api/health":
            self._send_json({"ok": True, "service": "ddb-control-center"})
            return

        if path == "/api/status":
            self._send_json(collect_full_status())
            return

        self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            body = self._read_json()
            if path == "/api/stack/start-all":
                self._send_json(start_all_stack())
                return
            if path == "/api/stack/stop-all":
                include_nodes = bool(body.get("includeNodes", True))
                self._send_json(stop_all_stack(include_nodes=include_nodes))
                return
            if path == "/api/task/run":
                task_name = str(body.get("task", ""))
                self._send_json(run_project_task(task_name))
                return
            if path == "/api/logs/clear":
                TASK_LOGS.clear()
                self._send_json({"ok": True})
                return

            parts = [p for p in path.split("/") if p]
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "service":
                sid, action = parts[2], parts[3]
                if action == "start":
                    self._send_json({"ok": True, "service": start_service(sid)})
                    return
                if action == "stop":
                    self._send_json({"ok": True, "service": stop_service(sid)})
                    return
                if action == "restart":
                    self._send_json({"ok": True, "service": restart_service(sid)})
                    return

            self._send_json({"ok": False, "error": "Unknown endpoint"}, HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)


def main() -> None:
    parser = argparse.ArgumentParser(description="DDB Ticket Booking Mission Control Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=4000)
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), ControlCenterHandler)
    print(f"Mission Control running at http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Mission Control.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
