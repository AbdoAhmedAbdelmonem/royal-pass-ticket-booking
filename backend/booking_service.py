"""Domain services for Distributed Ticket Booking using psycopg3 + CockroachDB."""

from __future__ import annotations

import datetime
import decimal
import json
import urllib.request
import uuid
from typing import Any, Sequence

import psycopg

from backend.db import DEFAULT_FAILOVER_DSNS, TxMetadata, run_with_retry


def _json_safe(val: Any) -> Any:
    if val is None or isinstance(val, (bool, int, float, str)):
        return val
    if isinstance(val, decimal.Decimal):
        return float(val)
    if isinstance(val, (datetime.datetime, datetime.date, datetime.time)):
        return val.isoformat()
    if isinstance(val, uuid.UUID):
        return str(val)
    if isinstance(val, list):
        return [_json_safe(x) for x in val]
    if isinstance(val, dict):
        return {k: _json_safe(v) for k, v in val.items()}
    return str(val)


def _row_dict(row: dict[str, Any]) -> dict[str, Any]:
    return {k: _json_safe(v) for k, v in row.items()}


def list_events(dsns: Sequence[str] = DEFAULT_FAILOVER_DSNS) -> tuple[list[dict[str, Any]], TxMetadata]:
    def tx(conn: psycopg.Connection[dict[str, Any]], _retries: int) -> list[dict[str, Any]]:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    e.event_id,
                    e.title,
                    e.category,
                    e.venue,
                    e.event_date,
                    e.total_tickets,
                    e.available_tickets,
                    COALESCE(MIN(t.price), 0) AS min_price,
                    COALESCE(MAX(t.price), 0) AS max_price
                FROM events e
                LEFT JOIN tickets t ON t.event_id = e.event_id
                GROUP BY e.event_id
                ORDER BY e.event_date ASC
                """
            )
            return [_row_dict(r) for r in cur.fetchall()]

    return run_with_retry(tx, dsns=dsns)


def list_event_tickets(
    event_id: str,
    status: str | None = None,
    dsns: Sequence[str] = DEFAULT_FAILOVER_DSNS,
) -> tuple[list[dict[str, Any]], TxMetadata]:
    def tx(conn: psycopg.Connection[dict[str, Any]], _retries: int) -> list[dict[str, Any]]:
        with conn.cursor() as cur:
            if status:
                cur.execute(
                    """
                    SELECT ticket_id, event_id, seat_label, tier, price, status, created_at
                    FROM tickets
                    WHERE event_id = %s AND status = %s
                    ORDER BY price DESC, seat_label ASC
                    """,
                    (event_id, status),
                )
            else:
                cur.execute(
                    """
                    SELECT ticket_id, event_id, seat_label, tier, price, status, created_at
                    FROM tickets
                    WHERE event_id = %s
                    ORDER BY price DESC, seat_label ASC
                    """,
                    (event_id,),
                )
            return [_row_dict(r) for r in cur.fetchall()]

    return run_with_retry(tx, dsns=dsns)


def list_users(dsns: Sequence[str] = DEFAULT_FAILOVER_DSNS) -> tuple[list[dict[str, Any]], TxMetadata]:
    def tx(conn: psycopg.Connection[dict[str, Any]], _retries: int) -> list[dict[str, Any]]:
        with conn.cursor() as cur:
            cur.execute("SELECT user_id, name, email, created_at FROM users ORDER BY created_at DESC")
            return [_row_dict(r) for r in cur.fetchall()]

    return run_with_retry(tx, dsns=dsns)


def get_or_create_user(
    name: str,
    email: str,
    dsns: Sequence[str] = DEFAULT_FAILOVER_DSNS,
) -> tuple[dict[str, Any], TxMetadata]:
    clean_name = name.strip()
    clean_email = email.strip().lower()
    if not clean_name or not clean_email:
        raise ValueError("Name and email are required")

    def tx(conn: psycopg.Connection[dict[str, Any]], _retries: int) -> dict[str, Any]:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO users (name, email)
                VALUES (%s, %s)
                ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
                RETURNING user_id, name, email, created_at
                """,
                (clean_name, clean_email),
            )
            return _row_dict(cur.fetchone())

    return run_with_retry(tx, dsns=dsns)


def book_ticket(
    user_id: str,
    event_id: str,
    ticket_id: str | None = None,
    idempotency_key: str | None = None,
    dsns: Sequence[str] = DEFAULT_FAILOVER_DSNS,
) -> tuple[dict[str, Any], TxMetadata]:
    """Atomically book a ticket with idempotency_key protection and 40001 retry."""
    key = (idempotency_key or str(uuid.uuid4())).strip()

    def tx(conn: psycopg.Connection[dict[str, Any]], retry_count: int) -> dict[str, Any]:
        with conn.cursor() as cur:
            # 1. Idempotency fast-path: return existing booking without modifying inventory.
            cur.execute(
                """
                SELECT
                    b.booking_id, b.user_id, b.ticket_id, b.idempotency_key,
                    b.booking_status, b.serving_node, b.retries, b.booking_time,
                    t.seat_label, t.tier, t.price, e.title AS event_title, e.event_id
                FROM bookings b
                JOIN tickets t ON t.ticket_id = b.ticket_id
                JOIN events e ON e.event_id = t.event_id
                WHERE b.idempotency_key = %s
                """,
                (key,),
            )
            existing = cur.fetchone()
            if existing:
                out = _row_dict(existing)
                out["idempotent_replay"] = True
                return out

            # 2. Pick and lock an available ticket.
            if ticket_id:
                cur.execute(
                    """
                    UPDATE tickets
                    SET status = 'booked'
                    WHERE ticket_id = %s AND event_id = %s AND status = 'available'
                    RETURNING ticket_id, event_id, seat_label, tier, price
                    """,
                    (ticket_id, event_id),
                )
                claimed = cur.fetchone()
                if not claimed:
                    raise ValueError("Selected ticket is no longer available")
            else:
                cur.execute(
                    """
                    SELECT ticket_id
                    FROM tickets
                    WHERE event_id = %s AND status = 'available'
                    ORDER BY price ASC, seat_label ASC
                    LIMIT 1
                    FOR UPDATE
                    """,
                    (event_id,),
                )
                candidate = cur.fetchone()
                if not candidate:
                    raise ValueError("Event is sold out (no available tickets)")
                cur.execute(
                    """
                    UPDATE tickets
                    SET status = 'booked'
                    WHERE ticket_id = %s AND status = 'available'
                    RETURNING ticket_id, event_id, seat_label, tier, price
                    """,
                    (candidate["ticket_id"],),
                )
                claimed = cur.fetchone()
                if not claimed:
                    raise ValueError("Ticket reservation race lost; please retry")

            # 3. Atomically decrement event inventory.
            cur.execute(
                """
                UPDATE events
                SET available_tickets = available_tickets - 1
                WHERE event_id = %s AND available_tickets > 0
                RETURNING title, available_tickets
                """,
                (event_id,),
            )
            ev_row = cur.fetchone()
            if not ev_row:
                raise ValueError("Event inventory exhausted")

            # 4. Identify CockroachDB gateway node handling this transaction.
            cur.execute("SELECT crdb_internal.node_id() AS node_id")
            node_id = int(cur.fetchone()["node_id"])

            # 5. Insert booking record.
            cur.execute(
                """
                INSERT INTO bookings (user_id, ticket_id, idempotency_key, booking_status, serving_node, retries)
                VALUES (%s, %s, %s, 'completed', %s, %s)
                RETURNING booking_id, user_id, ticket_id, idempotency_key, booking_status, serving_node, retries, booking_time
                """,
                (user_id, claimed["ticket_id"], key, node_id, retry_count),
            )
            booking = _row_dict(cur.fetchone())
            booking.update(
                {
                    "seat_label": claimed["seat_label"],
                    "tier": claimed["tier"],
                    "price": _json_safe(claimed["price"]),
                    "event_id": str(claimed["event_id"]),
                    "event_title": ev_row["title"],
                    "remaining_tickets": int(ev_row["available_tickets"]),
                    "idempotent_replay": False,
                }
            )
            return booking

    return run_with_retry(tx, dsns=dsns)


def list_bookings(
    user_id: str | None = None,
    limit: int = 50,
    dsns: Sequence[str] = DEFAULT_FAILOVER_DSNS,
) -> tuple[list[dict[str, Any]], TxMetadata]:
    def tx(conn: psycopg.Connection[dict[str, Any]], _retries: int) -> list[dict[str, Any]]:
        with conn.cursor() as cur:
            if user_id:
                cur.execute(
                    """
                    SELECT
                        b.booking_id, b.user_id, u.name AS user_name, u.email AS user_email,
                        b.ticket_id, t.seat_label, t.tier, t.price,
                        e.event_id, e.title AS event_title, e.venue, e.event_date,
                        b.idempotency_key, b.booking_status, b.serving_node, b.retries, b.booking_time
                    FROM bookings b
                    JOIN users u ON u.user_id = b.user_id
                    JOIN tickets t ON t.ticket_id = b.ticket_id
                    JOIN events e ON e.event_id = t.event_id
                    WHERE b.user_id = %s
                    ORDER BY b.booking_time DESC
                    LIMIT %s
                    """,
                    (user_id, limit),
                )
            else:
                cur.execute(
                    """
                    SELECT
                        b.booking_id, b.user_id, u.name AS user_name, u.email AS user_email,
                        b.ticket_id, t.seat_label, t.tier, t.price,
                        e.event_id, e.title AS event_title, e.venue, e.event_date,
                        b.idempotency_key, b.booking_status, b.serving_node, b.retries, b.booking_time
                    FROM bookings b
                    JOIN users u ON u.user_id = b.user_id
                    JOIN tickets t ON t.ticket_id = b.ticket_id
                    JOIN events e ON e.event_id = t.event_id
                    ORDER BY b.booking_time DESC
                    LIMIT %s
                    """,
                    (limit,),
                )
            return [_row_dict(r) for r in cur.fetchall()]

    return run_with_retry(tx, dsns=dsns)


def get_cluster_telemetry(
    lb_stats_url: str = "http://127.0.0.1:8088/stats",
    dsns: Sequence[str] = DEFAULT_FAILOVER_DSNS,
) -> tuple[dict[str, Any], TxMetadata]:
    def tx(conn: psycopg.Connection[dict[str, Any]], _retries: int) -> dict[str, Any]:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT node_id, address, sql_address, build_tag, is_live, started_at
                FROM crdb_internal.gossip_nodes
                ORDER BY node_id
                """
            )
            nodes = [_row_dict(r) for r in cur.fetchall()]
            cur.execute("SHOW RANGES FROM DATABASE ticket_booking WITH DETAILS")
            ranges = [_row_dict(r) for r in cur.fetchall()]
            return {"nodes": nodes, "ranges": ranges}

    db_data, meta = run_with_retry(tx, dsns=dsns)
    lb_stats = None
    try:
        with urllib.request.urlopen(lb_stats_url, timeout=1.5) as resp:
            lb_stats = json.loads(resp.read().decode("utf-8"))
    except Exception:
        lb_stats = None
    db_data["load_balancer"] = lb_stats
    return db_data, meta
