"""Concurrent load, contention, and idempotency stress tests against CockroachDB.

Tests:
1. Concurrent multi-node insertions across the Load Balancer (:26250)
2. 25-worker high-contention booking race on 10 tickets (verifies 40001 retries & zero overselling)
3. 10-worker parallel idempotent replay storm (verifies single ticket deduction)
"""

from __future__ import annotations

import datetime
import json
import sys
import time
import uuid
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.booking_service import book_ticket, get_or_create_user
from backend.db import DEFAULT_FAILOVER_DSNS, run_with_retry


def create_isolated_event(ticket_count: int) -> tuple[str, list[str]]:
    def tx(conn, _retries):
        with conn.cursor() as cur:
            ev_date = datetime.datetime.utcnow() + datetime.timedelta(days=5)
            cur.execute(
                """
                INSERT INTO events (title, category, venue, event_date, total_tickets, available_tickets)
                VALUES (%s, 'StressTest', 'Test Sandbox', %s, %s, %s)
                RETURNING event_id
                """,
                (f"[LOADTEST] {uuid.uuid4().hex[:8]}", ev_date, ticket_count, ticket_count),
            )
            event_id = str(cur.fetchone()["event_id"])
            ticket_ids = []
            for idx in range(1, ticket_count + 1):
                cur.execute(
                    """
                    INSERT INTO tickets (event_id, seat_label, tier, price, status)
                    VALUES (%s, %s, 'Standard', 100.00, 'available')
                    RETURNING ticket_id
                    """,
                    (event_id, f"T-{idx:02d}"),
                )
                ticket_ids.append(str(cur.fetchone()["ticket_id"]))
            return event_id, ticket_ids

    (event_id, ticket_ids), _ = run_with_retry(tx)
    return event_id, ticket_ids


def cleanup_test_data(event_ids: list[str], user_ids: list[str]) -> None:
    def tx(conn, _retries):
        with conn.cursor() as cur:
            cur.execute(
                """
                DELETE FROM bookings
                WHERE user_id = ANY(%s)
                   OR ticket_id IN (SELECT ticket_id FROM tickets WHERE event_id = ANY(%s))
                   OR ticket_id IN (
                       SELECT t.ticket_id FROM tickets t
                       JOIN events e ON e.event_id = t.event_id
                       WHERE e.title LIKE '[LOADTEST]%%'
                   )
                """,
                (user_ids, event_ids),
            )
            cur.execute("DELETE FROM events WHERE event_id = ANY(%s) OR title LIKE '[LOADTEST]%%'", (event_ids,))
            cur.execute("DELETE FROM users WHERE user_id = ANY(%s) OR email LIKE 'loadworker_%%@test.local'", (user_ids,))

    run_with_retry(tx)


def test_concurrent_insertions(worker_count: int = 12) -> tuple[list[str], dict]:
    t0 = time.perf_counter()
    node_hits: Counter[int] = Counter()
    user_ids: list[str] = []

    def create_worker(i: int):
        u, meta = get_or_create_user(
            f"LoadWorker {i}",
            f"loadworker_{uuid.uuid4().hex[:10]}@test.local",
        )
        return str(u["user_id"]), meta.serving_node, meta.retries

    total_retries = 0
    with ThreadPoolExecutor(max_workers=worker_count) as pool:
        futs = [pool.submit(create_worker, i) for i in range(worker_count)]
        for fut in as_completed(futs):
            uid, nid, retries = fut.result()
            user_ids.append(uid)
            if nid is not None:
                node_hits[nid] += 1
            total_retries += retries

    duration_ms = round((time.perf_counter() - t0) * 1000, 2)
    assert len(user_ids) == worker_count
    assert len(node_hits) >= 2, f"Expected load spread across >=2 nodes, got {dict(node_hits)}"
    return user_ids, {
        "inserted_users": len(user_ids),
        "node_distribution": dict(sorted(node_hits.items())),
        "retries": total_retries,
        "duration_ms": duration_ms,
    }


def test_contention_race(
    user_ids: list[str],
    created_events: list[str],
    total_tickets: int = 10,
    workers: int = 25,
) -> dict:
    event_id, _ = create_isolated_event(total_tickets)
    created_events.append(event_id)
    t0 = time.perf_counter()
    succeeded = 0
    sold_out = 0
    other_errors = 0
    retries = 0
    node_hits: Counter[int] = Counter()
    booked_tickets: set[str] = set()

    def attempt(idx: int):
        uid = user_ids[idx % len(user_ids)]
        return book_ticket(uid, event_id, idempotency_key=f"race-{uuid.uuid4()}")

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [pool.submit(attempt, i) for i in range(workers)]
        for fut in as_completed(futs):
            try:
                booking, meta = fut.result()
                succeeded += 1
                retries += meta.retries
                booked_tickets.add(booking["ticket_id"])
                if meta.serving_node is not None:
                    node_hits[meta.serving_node] += 1
            except ValueError as exc:
                if "sold out" in str(exc).lower() or "exhausted" in str(exc).lower() or "race" in str(exc).lower():
                    sold_out += 1
                else:
                    other_errors += 1

    # Verify DB invariants
    def check_inv(conn, _r):
        with conn.cursor() as cur:
            cur.execute("SELECT available_tickets FROM events WHERE event_id = %s", (event_id,))
            avail = int(cur.fetchone()["available_tickets"])
            cur.execute(
                """
                SELECT COUNT(*) AS cnt, COUNT(DISTINCT b.ticket_id) AS uniq
                FROM bookings b
                JOIN tickets t ON t.ticket_id = b.ticket_id
                WHERE t.event_id = %s AND b.booking_status = 'completed'
                """,
                (event_id,),
            )
            row = cur.fetchone()
            return avail, int(row["cnt"]), int(row["uniq"])

    (avail, db_cnt, db_uniq), _ = run_with_retry(check_inv)
    assert avail == 0, f"Expected 0 available tickets, got {avail}"
    assert db_cnt == total_tickets, f"Expected {total_tickets} bookings, got {db_cnt}"
    assert db_uniq == total_tickets, f"Double-booking detected! uniq={db_uniq}, cnt={db_cnt}"
    assert succeeded == total_tickets and other_errors == 0

    return {
        "total_tickets": total_tickets,
        "concurrent_workers": workers,
        "succeeded": succeeded,
        "rejected_sold_out": sold_out,
        "serialization_retries": retries,
        "db_available_after": avail,
        "node_distribution": dict(sorted(node_hits.items())),
        "duration_ms": round((time.perf_counter() - t0) * 1000, 2),
    }


def test_idempotency_storm(user_id: str, created_events: list[str], workers: int = 10) -> dict:
    event_id, _ = create_isolated_event(5)
    created_events.append(event_id)
    shared_key = f"idem-storm-{uuid.uuid4()}"
    t0 = time.perf_counter()
    booking_ids: set[str] = set()
    replays = 0
    fresh = 0
    retries = 0

    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = [
            pool.submit(book_ticket, user_id, event_id, None, shared_key, DEFAULT_FAILOVER_DSNS)
            for _ in range(workers)
        ]
        for fut in as_completed(futs):
            booking, meta = fut.result()
            booking_ids.add(booking["booking_id"])
            retries += meta.retries
            if booking.get("idempotent_replay"):
                replays += 1
            else:
                fresh += 1

    def check_avail(conn, _r):
        with conn.cursor() as cur:
            cur.execute("SELECT available_tickets FROM events WHERE event_id = %s", (event_id,))
            return int(cur.fetchone()["available_tickets"])

    avail, _ = run_with_retry(check_avail)
    assert len(booking_ids) == 1, f"Expected single canonical booking, got {booking_ids}"
    assert avail == 4, f"Expected 4 remaining tickets (5 - 1), got {avail}"

    return {
        "concurrent_identical_requests": workers,
        "unique_bookings_created": len(booking_ids),
        "fresh_responses": fresh,
        "idempotent_replays": replays,
        "retries": retries,
        "remaining_tickets": avail,
        "duration_ms": round((time.perf_counter() - t0) * 1000, 2),
    }


def main() -> None:
    created_events: list[str] = []
    created_users: list[str] = []
    try:
        user_ids, insert_report = test_concurrent_insertions(12)
        created_users.extend(user_ids)

        race_report = test_contention_race(user_ids, created_events, total_tickets=10, workers=25)
        idem_report = test_idempotency_storm(user_ids[0], created_events, workers=10)

        report = {
            "ok": True,
            "concurrent_insertions": insert_report,
            "contention_race": race_report,
            "idempotency_storm": idem_report,
        }
        print(json.dumps(report, indent=2))
    finally:
        cleanup_test_data(created_events, created_users)


if __name__ == "__main__":
    main()
