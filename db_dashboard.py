"""Lightweight PostgreSQL / CockroachDB Dashboard server for ticket_booking.

Bridges browser HTTP/JSON requests from dashboard.html to CockroachDB using
psycopg3 over the PostgreSQL wire protocol.
"""

from __future__ import annotations

import argparse
import datetime
import decimal
import json
import os
import socket
import time
import uuid
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import psycopg
from psycopg import sql

DEFAULT_DSN = "postgresql://root@localhost:26257/ticket_booking?sslmode=disable"
BASE_DIR = Path(__file__).resolve().parent
DASHBOARD_HTML = BASE_DIR / "dashboard.html"


def serialize_value(value: Any) -> Any:
    """Convert database field values into JSON-serializable primitives."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, decimal.Decimal):
        return float(value) if value.is_finite() else str(value)
    if isinstance(value, (datetime.datetime, datetime.date, datetime.time)):
        return value.isoformat()
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, (bytes, bytearray, memoryview)):
        return "0x" + bytes(value).hex()
    if isinstance(value, (list, tuple)):
        return [serialize_value(item) for item in value]
    return str(value)


def validate_dsn(dsn: str | None) -> str:
    """Return a trimmed PostgreSQL/CockroachDB connection URI or raise ValueError."""
    candidate = (dsn or DEFAULT_DSN).strip()
    if not candidate:
        return DEFAULT_DSN
    parsed = urlparse(candidate)
    if parsed.scheme not in ("postgresql", "postgres"):
        raise ValueError("Connection string must start with postgresql:// or postgres://")
    return candidate


def open_connection(dsn: str, autocommit: bool = True) -> psycopg.Connection[Any]:
    """Open a short-lived psycopg3 connection with fast offline detection and query timeout."""
    parsed = urlparse(dsn)
    target_host = "127.0.0.1" if parsed.hostname == "localhost" else (parsed.hostname or "127.0.0.1")
    target_port = parsed.port or 5432

    # Fast TCP pre-check (0.35s) avoids libpq's multi-second SYN stall on stopped Windows nodes.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.35)
        if probe.connect_ex((target_host, target_port)) != 0:
            raise psycopg.OperationalError(
                f"Cannot reach {target_host}:{target_port} (node or load balancer is offline)"
            )

    kwargs: dict[str, Any] = {
        "connect_timeout": 2,
        "autocommit": autocommit,
        "options": "-c statement_timeout=2500",
    }
    if parsed.hostname == "localhost" and "hostaddr=" not in (parsed.query or ""):
        kwargs["hostaddr"] = "127.0.0.1"
    return psycopg.connect(dsn, **kwargs)


def test_connection(dsn: str) -> dict[str, Any]:
    """Verify database connectivity and collect server metadata."""
    clean_dsn = validate_dsn(dsn)
    t0 = time.perf_counter()
    with open_connection(clean_dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_database(), current_user, version()")
            db_name, db_user, db_version = cur.fetchone()
            node_id = None
            try:
                cur.execute("SELECT crdb_internal.node_id()")
                row = cur.fetchone()
                node_id = row[0] if row else None
            except psycopg.Error:
                node_id = None
    latency_ms = round((time.perf_counter() - t0) * 1000, 2)
    return {
        "ok": True,
        "dsn": clean_dsn,
        "database": db_name,
        "user": db_user,
        "version": db_version,
        "node_id": serialize_value(node_id),
        "latency_ms": latency_ms,
    }


def fetch_overview(dsn: str) -> dict[str, Any]:
    """Fetch connection status, cluster nodes, ranges, and public table metadata."""
    clean_dsn = validate_dsn(dsn)
    t0 = time.perf_counter()
    with open_connection(clean_dsn) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT current_database(), current_user, version()")
            db_name, db_user, db_version = cur.fetchone()

            node_id = None
            is_cockroach = False
            nodes: list[dict[str, Any]] = []
            try:
                cur.execute("SELECT crdb_internal.node_id()")
                row = cur.fetchone()
                node_id = row[0] if row else None
                is_cockroach = True
                cur.execute(
                    """
                    SELECT node_id, address, sql_address, build_tag, is_live, started_at
                    FROM crdb_internal.gossip_nodes
                    ORDER BY node_id
                    """
                )
                cols = [d.name for d in cur.description]
                nodes = [
                    {col: serialize_value(val) for col, val in zip(cols, rec)}
                    for rec in cur.fetchall()
                ]
            except psycopg.Error:
                pass

            cur.execute(
                """
                SELECT table_name
                FROM information_schema.tables
                WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
                ORDER BY table_name
                """
            )
            table_names = [row[0] for row in cur.fetchall()]

            cur.execute(
                """
                SELECT table_name, column_name, data_type, is_nullable, column_default
                FROM information_schema.columns
                WHERE table_schema = 'public'
                ORDER BY table_name, ordinal_position
                """
            )
            columns_by_table: dict[str, list[dict[str, Any]]] = {t: [] for t in table_names}
            for tname, cname, dtype, nullable, default in cur.fetchall():
                if tname in columns_by_table:
                    columns_by_table[tname].append(
                        {
                            "name": cname,
                            "type": dtype,
                            "nullable": nullable == "YES",
                            "default": default,
                        }
                    )

            constraints_by_table: dict[str, list[dict[str, Any]]] = {t: [] for t in table_names}
            try:
                cur.execute(
                    """
                    SELECT tc.table_name, tc.constraint_name, tc.constraint_type, kcu.column_name
                    FROM information_schema.table_constraints tc
                    LEFT JOIN information_schema.key_column_usage kcu
                      ON tc.constraint_name = kcu.constraint_name
                     AND tc.table_schema = kcu.table_schema
                     AND tc.table_name = kcu.table_name
                    WHERE tc.table_schema = 'public'
                    ORDER BY tc.table_name, tc.constraint_type, tc.constraint_name
                    """
                )
                for tname, cname, ctype, colname in cur.fetchall():
                    if tname in constraints_by_table:
                        constraints_by_table[tname].append(
                            {
                                "name": cname,
                                "type": ctype,
                                "column": colname,
                            }
                        )
            except psycopg.Error:
                pass

            row_counts: dict[str, int] = {t: 0 for t in table_names}
            if table_names:
                union_parts = [
                    sql.SQL("SELECT {}::STRING AS tbl, COUNT(*)::INT8 AS cnt FROM {}.{}").format(
                        sql.Literal(tname), sql.Identifier("public"), sql.Identifier(tname)
                    )
                    for tname in table_names
                ]
                cur.execute(sql.SQL(" UNION ALL ").join(union_parts))
                for tname, cnt in cur.fetchall():
                    row_counts[tname] = int(cnt)

            tables: list[dict[str, Any]] = []
            for tname in table_names:
                row_count = row_counts.get(tname, 0)

                create_sql = None
                if is_cockroach:
                    try:
                        show_stmt = sql.SQL("SHOW CREATE TABLE {}.{}").format(
                            sql.Identifier("public"), sql.Identifier(tname)
                        )
                        cur.execute(show_stmt)
                        res = cur.fetchone()
                        create_sql = res[1] if res and len(res) > 1 else None
                    except psycopg.Error:
                        create_sql = None

                tables.append(
                    {
                        "name": tname,
                        "row_count": row_count,
                        "columns": columns_by_table.get(tname, []),
                        "constraints": constraints_by_table.get(tname, []),
                        "create_sql": create_sql,
                    }
                )

            ranges: list[dict[str, Any]] = []
            if is_cockroach:
                try:
                    range_stmt = sql.SQL("SHOW RANGES FROM DATABASE {} WITH DETAILS").format(
                        sql.Identifier(db_name)
                    )
                    cur.execute(range_stmt)
                    rcols = [d.name for d in cur.description]
                    ranges = [
                        {col: serialize_value(val) for col, val in zip(rcols, rec)}
                        for rec in cur.fetchall()
                    ]
                except psycopg.Error:
                    ranges = []

    latency_ms = round((time.perf_counter() - t0) * 1000, 2)
    return {
        "ok": True,
        "dsn": clean_dsn,
        "is_cockroach": is_cockroach,
        "connection": {
            "database": db_name,
            "user": db_user,
            "version": db_version,
            "node_id": serialize_value(node_id),
            "latency_ms": latency_ms,
        },
        "nodes": nodes,
        "tables": tables,
        "ranges": ranges,
    }


def fetch_table_preview(dsn: str, table_name: str, limit: int = 100) -> dict[str, Any]:
    """Return up to `limit` rows from a validated public table."""
    clean_dsn = validate_dsn(dsn)
    bounded_limit = max(1, min(int(limit), 500))
    t0 = time.perf_counter()
    with open_connection(clean_dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT column_name
                FROM information_schema.columns
                WHERE table_schema = 'public' AND table_name = %s
                ORDER BY ordinal_position
                """,
                (table_name,),
            )
            available_cols = [r[0] for r in cur.fetchall()]
            if not available_cols:
                raise ValueError(f"Unknown table: {table_name}")

            # Order chronologically from oldest (top) to newest (bottom) when time columns exist.
            order_cols = [
                col for col in ("booking_time", "created_at", "event_date") if col in available_cols
            ]
            if "seat_label" in available_cols:
                order_cols.append("seat_label")

            if order_cols:
                order_clause = sql.SQL(", ").join(
                    sql.SQL("{} ASC").format(sql.Identifier(c)) for c in order_cols
                )
                query = sql.SQL("SELECT * FROM {}.{} ORDER BY {} LIMIT %s").format(
                    sql.Identifier("public"), sql.Identifier(table_name), order_clause
                )
            else:
                query = sql.SQL("SELECT * FROM {}.{} LIMIT %s").format(
                    sql.Identifier("public"), sql.Identifier(table_name)
                )
            cur.execute(query, (bounded_limit,))
            columns = [d.name for d in cur.description] if cur.description else []
            rows = [[serialize_value(v) for v in rec] for rec in cur.fetchall()]
    duration_ms = round((time.perf_counter() - t0) * 1000, 2)
    return {
        "ok": True,
        "table": table_name,
        "columns": columns,
        "rows": rows,
        "row_count": len(rows),
        "duration_ms": duration_ms,
    }


def run_sql_query(dsn: str, query_text: str) -> dict[str, Any]:
    """Execute one or more SQL statements and return structured result sets."""
    clean_dsn = validate_dsn(dsn)
    sql_str = (query_text or "").strip()
    if not sql_str:
        raise ValueError("SQL query cannot be empty")

    t0 = time.perf_counter()
    result_sets: list[dict[str, Any]] = []
    with open_connection(clean_dsn) as conn:
        with conn.cursor() as cur:
            cur.execute(sql_str)
            while True:
                if cur.description is not None:
                    cols = [d.name for d in cur.description]
                    rows = [[serialize_value(v) for v in rec] for rec in cur.fetchall()]
                    result_sets.append(
                        {
                            "columns": cols,
                            "rows": rows,
                            "row_count": len(rows),
                            "status_message": cur.statusmessage or f"{len(rows)} row(s)",
                        }
                    )
                else:
                    result_sets.append(
                        {
                            "columns": [],
                            "rows": [],
                            "row_count": cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0,
                            "status_message": cur.statusmessage or "Command executed",
                        }
                    )
                if not cur.nextset():
                    break

    duration_ms = round((time.perf_counter() - t0) * 1000, 2)
    primary = result_sets[-1] if result_sets else {
        "columns": [],
        "rows": [],
        "row_count": 0,
        "status_message": "OK",
    }
    return {
        "ok": True,
        "duration_ms": duration_ms,
        "columns": primary["columns"],
        "rows": primary["rows"],
        "row_count": primary["row_count"],
        "status_message": primary["status_message"],
        "result_sets": result_sets,
    }


class DashboardHandler(BaseHTTPRequestHandler):
    """HTTP request handler serving dashboard.html and JSON DB endpoints."""

    server_version = "DDBPostgresDashboard/1.0"

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, payload: dict[str, Any], status: int = HTTPStatus.OK) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def log_message(self, format: str, *args: Any) -> None:
        # Suppress noisy per-request stderr logs unless debugging.
        if os.environ.get("DASHBOARD_VERBOSE"):
            super().log_message(format, *args)

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.end_headers()

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path in ("/", "/dashboard.html", "/index.html"):
            if not DASHBOARD_HTML.exists():
                self._send_json({"ok": False, "error": "dashboard.html not found"}, HTTPStatus.NOT_FOUND)
                return
            html_bytes = DASHBOARD_HTML.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html_bytes)))
            self.end_headers()
            self.wfile.write(html_bytes)
            return

        if path == "/api/health":
            self._send_json(
                {
                    "ok": True,
                    "service": "ddb-postgres-dashboard",
                    "default_dsn": DEFAULT_DSN,
                }
            )
            return

        self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            body = self._read_json_body()
            dsn = body.get("dsn", DEFAULT_DSN)
            if path == "/api/test-connection":
                self._send_json(test_connection(dsn))
            elif path == "/api/overview":
                self._send_json(fetch_overview(dsn))
            elif path == "/api/table-preview":
                table = str(body.get("table", ""))
                limit = int(body.get("limit", 100))
                self._send_json(fetch_table_preview(dsn, table, limit))
            elif path == "/api/query":
                query_text = str(body.get("sql", ""))
                self._send_json(run_sql_query(dsn, query_text))
            else:
                self._send_json({"ok": False, "error": "Unknown endpoint"}, HTTPStatus.NOT_FOUND)
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)
        except psycopg.Error as exc:
            sqlstate = getattr(exc, "sqlstate", None)
            msg = str(exc).strip()
            if sqlstate == "57014" or "statement timeout" in msg.lower():
                msg = (
                    "Query timed out after 2.5s — Raft consensus requires at least 2 of 3 "
                    "CockroachDB nodes online for reads/writes."
                )
            self._send_json(
                {
                    "ok": False,
                    "error": msg,
                    "sqlstate": sqlstate,
                },
                HTTPStatus.BAD_REQUEST,
            )
        except Exception as exc:  # pragma: no cover - defensive fallback
            self._send_json({"ok": False, "error": f"Internal error: {exc}"}, HTTPStatus.INTERNAL_SERVER_ERROR)


def main() -> None:
    parser = argparse.ArgumentParser(description="PostgreSQL/CockroachDB Web Dashboard Server")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("PORT", "5050")),
        help="Bind port (default: 5050)",
    )
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), DashboardHandler)
    print(f"PostgreSQL / CockroachDB Dashboard running at http://{args.host}:{args.port}", flush=True)
    print(f"Default connection URI: {DEFAULT_DSN}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down dashboard server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
