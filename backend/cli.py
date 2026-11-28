"""Command-line interface for the Distributed Ticket Booking System."""

from __future__ import annotations

import argparse
import json
import sys
import uuid
from pathlib import Path

# Allow running directly as `python backend/cli.py` from repo root.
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
)


def main() -> None:
    parser = argparse.ArgumentParser(description="Distributed Ticket Booking CLI (CockroachDB + psycopg3)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("cluster", help="Show CockroachDB nodes, ranges, and load balancer stats")
    sub.add_parser("events", help="List all events and available ticket counts")

    p_tickets = sub.add_parser("tickets", help="List tickets for an event")
    p_tickets.add_argument("event_id")
    p_tickets.add_argument("--status", choices=["available", "pending", "booked"], default=None)

    p_user = sub.add_parser("create-user", help="Create or fetch a user")
    p_user.add_argument("--name", required=True)
    p_user.add_argument("--email", required=True)

    p_book = sub.add_parser("book", help="Book a ticket with idempotency and retry handling")
    p_book.add_argument("--user-id", required=True)
    p_book.add_argument("--event-id", required=True)
    p_book.add_argument("--ticket-id", default=None)
    p_book.add_argument("--idempotency-key", default=None)

    p_bookings = sub.add_parser("bookings", help="List bookings")
    p_bookings.add_argument("--user-id", default=None)
    p_bookings.add_argument("--limit", type=int, default=20)

    args = parser.parse_args()

    if args.cmd == "cluster":
        data, meta = get_cluster_telemetry()
    elif args.cmd == "events":
        data, meta = list_events()
    elif args.cmd == "tickets":
        data, meta = list_event_tickets(args.event_id, status=args.status)
    elif args.cmd == "create-user":
        data, meta = get_or_create_user(args.name, args.email)
    elif args.cmd == "book":
        key = args.idempotency_key or str(uuid.uuid4())
        data, meta = book_ticket(args.user_id, args.event_id, ticket_id=args.ticket_id, idempotency_key=key)
    else:
        data, meta = list_bookings(user_id=args.user_id, limit=args.limit)

    print(
        json.dumps(
            {
                "data": data,
                "meta": {
                    "serving_node": meta.serving_node,
                    "dsn_used": meta.dsn_used,
                    "retries": meta.retries,
                    "failovers": meta.failovers,
                    "duration_ms": meta.duration_ms,
                },
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
