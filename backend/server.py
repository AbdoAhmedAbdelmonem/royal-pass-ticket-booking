"""Standalone Python REST API server backed by psycopg3 & CockroachDB Load Balancer.

Optional alternative/companion to the Next.js API routes for CLI/API evaluation.
Exposes endpoints on http://127.0.0.1:8090.
"""

from __future__ import annotations

import argparse
import json
import sys
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.booking_service import (
    book_ticket,
    get_cluster_telemetry,
    get_or_create_user,
    list_bookings,
    list_event_tickets,
    list_events,
    list_users,
)


class BookingApiHandler(BaseHTTPRequestHandler):
    server_version = "DDBTicketBookingAPI/1.0"

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, payload: dict[str, Any], status: int = HTTPStatus.OK) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict[str, Any]:
        n = int(self.headers.get("Content-Length", "0") or 0)
        return json.loads(self.rfile.read(n).decode("utf-8")) if n > 0 else {}

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._cors()
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)
        try:
            if path == "/api/health":
                data, meta = get_cluster_telemetry()
                self._send_json({"ok": True, "data": data, "meta": meta.__dict__})
            elif path == "/api/events":
                data, meta = list_events()
                self._send_json({"ok": True, "events": data, "meta": meta.__dict__})
            elif path.startswith("/api/events/") and path.endswith("/tickets"):
                event_id = path.split("/")[3]
                status_filter = qs.get("status", [None])[0]
                data, meta = list_event_tickets(event_id, status=status_filter)
                self._send_json({"ok": True, "tickets": data, "meta": meta.__dict__})
            elif path == "/api/users":
                data, meta = list_users()
                self._send_json({"ok": True, "users": data, "meta": meta.__dict__})
            elif path == "/api/bookings":
                uid = qs.get("user_id", [None])[0]
                data, meta = list_bookings(user_id=uid)
                self._send_json({"ok": True, "bookings": data, "meta": meta.__dict__})
            else:
                self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        try:
            body = self._read_json()
            if path == "/api/users":
                user, meta = get_or_create_user(body.get("name", ""), body.get("email", ""))
                self._send_json({"ok": True, "user": user, "meta": meta.__dict__})
            elif path == "/api/bookings":
                booking, meta = book_ticket(
                    user_id=body["user_id"],
                    event_id=body["event_id"],
                    ticket_id=body.get("ticket_id"),
                    idempotency_key=body.get("idempotency_key"),
                )
                self._send_json({"ok": True, "booking": booking, "meta": meta.__dict__})
            else:
                self._send_json({"ok": False, "error": "Not found"}, HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self._send_json({"ok": False, "error": str(exc)}, HTTPStatus.BAD_REQUEST)


def main() -> None:
    parser = argparse.ArgumentParser(description="Python psycopg3 Ticket Booking REST API")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8090)
    args = parser.parse_args()
    srv = ThreadingHTTPServer((args.host, args.port), BookingApiHandler)
    print(f"Python psycopg3 Booking API listening on http://{args.host}:{args.port}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
