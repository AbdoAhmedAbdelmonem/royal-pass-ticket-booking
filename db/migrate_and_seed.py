"""Idempotent schema hardening migration and initial seed for ticket_booking."""

from __future__ import annotations

import datetime
import hashlib
import os
import sys
from pathlib import Path
from urllib.parse import urlparse

import psycopg

DEFAULT_DSN = "postgresql://root@localhost:26257/ticket_booking?sslmode=disable"


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=64)
    return f"scrypt${salt.hex()}${digest.hex()}"


def connect(dsn: str) -> psycopg.Connection:
    parsed = urlparse(dsn)
    kwargs = {"connect_timeout": 5, "autocommit": True}
    if parsed.hostname == "localhost":
        kwargs["hostaddr"] = "127.0.0.1"
    return psycopg.connect(dsn, **kwargs)


MIGRATION_STATEMENTS = [
    # Users auth enhancement
    "ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash STRING NULL;",
    # Events enhancements & bounds
    "ALTER TABLE events ADD COLUMN IF NOT EXISTS category STRING NOT NULL DEFAULT 'Conference';",
    "ALTER TABLE events ADD COLUMN IF NOT EXISTS venue STRING NOT NULL DEFAULT 'Main Arena';",
    "ALTER TABLE events ADD CONSTRAINT IF NOT EXISTS check_events_total_pos CHECK (total_tickets > 0);",
    "ALTER TABLE events ADD CONSTRAINT IF NOT EXISTS check_events_avail_nonneg CHECK (available_tickets >= 0);",
    "ALTER TABLE events ADD CONSTRAINT IF NOT EXISTS check_events_inventory_bounds CHECK (available_tickets <= total_tickets);",
    # Tickets enhancements & covering index
    "ALTER TABLE tickets ADD COLUMN IF NOT EXISTS seat_label STRING NOT NULL DEFAULT 'GA';",
    "ALTER TABLE tickets ADD COLUMN IF NOT EXISTS tier STRING NOT NULL DEFAULT 'Standard';",
    "ALTER TABLE tickets ADD CONSTRAINT IF NOT EXISTS check_tickets_price_nonneg CHECK (price >= 0);",
    "ALTER TABLE tickets ALTER COLUMN event_id SET NOT NULL;",
    "ALTER TABLE tickets ALTER COLUMN status SET NOT NULL;",
    "CREATE INDEX IF NOT EXISTS idx_tickets_event_status ON tickets (event_id, status) STORING (seat_label, tier, price);",
    # Bookings enhancements & double-booking protection
    "ALTER TABLE bookings ADD COLUMN IF NOT EXISTS serving_node INT NULL;",
    "ALTER TABLE bookings ADD COLUMN IF NOT EXISTS retries INT NOT NULL DEFAULT 0;",
    "ALTER TABLE bookings ALTER COLUMN user_id SET NOT NULL;",
    "ALTER TABLE bookings ALTER COLUMN ticket_id SET NOT NULL;",
    "ALTER TABLE bookings ALTER COLUMN booking_status SET NOT NULL;",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_active_ticket ON bookings (ticket_id) WHERE booking_status != 'failed';",
    "CREATE INDEX IF NOT EXISTS idx_bookings_user_time ON bookings (user_id, booking_time DESC) STORING (ticket_id, booking_status, idempotency_key, serving_node, retries);",
    "CREATE INDEX IF NOT EXISTS idx_events_date ON events (event_date ASC);",
]


SEED_EVENTS = [
    {
        "title": "Alexandria Distributed Systems Summit",
        "category": "Tech Summit",
        "venue": "Bibliotheca Alexandrina Great Hall",
        "days_ahead": 14,
        "tiers": [
            ("VIP", "A", 6, "950.00"),
            ("Front", "B", 8, "550.00"),
            ("Standard", "C", 10, "280.00"),
        ],
    },
    {
        "title": "Mediterranean AI & Cloud Expo",
        "category": "Conference",
        "venue": "Alexandria Convention Center",
        "days_ahead": 21,
        "tiers": [
            ("VIP", "V", 4, "820.00"),
            ("Front", "F", 8, "460.00"),
            ("Standard", "S", 12, "220.00"),
        ],
    },
    {
        "title": "Nile Philharmonic: Symphony Night",
        "category": "Music",
        "venue": "Sayed Darwish Opera House",
        "days_ahead": 9,
        "tiers": [
            ("Orchestra", "O", 6, "750.00"),
            ("Balcony", "L", 8, "420.00"),
            ("Gallery", "G", 10, "190.00"),
        ],
    },
    {
        "title": "Coastal Derby Finals 2026",
        "category": "Sports",
        "venue": "Borg El Arab Stadium",
        "days_ahead": 30,
        "tiers": [
            ("Club Box", "X", 4, "1200.00"),
            ("Lower Bowl", "M", 10, "480.00"),
            ("Upper Tier", "U", 12, "180.00"),
        ],
    },
]

SEED_USERS = [
    ("Omar Hassan", "omar.hassan@alexu.edu.eg"),
    ("Salma El-Masry", "salma.masry@alexu.edu.eg"),
    ("Youssef Adel", "youssef.adel@alexu.edu.eg"),
]


def run_migration(dsn: str = DEFAULT_DSN) -> None:
    with connect(dsn) as conn:
        with conn.cursor() as cur:
            for stmt in MIGRATION_STATEMENTS:
                cur.execute(stmt)
            print(f"Applied {len(MIGRATION_STATEMENTS)} schema hardening statements.")

            cur.execute("SELECT COUNT(*) FROM users")
            user_count = int(cur.fetchone()[0])
            if user_count == 0:
                demo_hash = hash_password("demo1234")
                for name, email in SEED_USERS:
                    cur.execute(
                        "INSERT INTO users (name, email, password_hash) VALUES (%s, %s, %s) ON CONFLICT (email) DO NOTHING",
                        (name, email, demo_hash),
                    )
                print(f"Seeded {len(SEED_USERS)} sample users (demo password: demo1234).")
            else:
                cur.execute("SELECT user_id FROM users WHERE password_hash IS NULL")
                missing_pw = cur.fetchall()
                if missing_pw:
                    demo_hash = hash_password("demo1234")
                    cur.execute("UPDATE users SET password_hash = %s WHERE password_hash IS NULL", (demo_hash,))
                    print(f"Backfilled demo password hash for {len(missing_pw)} existing user(s).")

            cur.execute("SELECT COUNT(*) FROM events")
            event_count = int(cur.fetchone()[0])
            if event_count == 0:
                now = datetime.datetime.utcnow().replace(minute=0, second=0, microsecond=0)
                for ev in SEED_EVENTS:
                    total = sum(count for _, _, count, _ in ev["tiers"])
                    ev_date = now + datetime.timedelta(days=ev["days_ahead"], hours=19)
                    cur.execute(
                        """
                        INSERT INTO events (title, category, venue, event_date, total_tickets, available_tickets)
                        VALUES (%s, %s, %s, %s, %s, %s)
                        RETURNING event_id
                        """,
                        (ev["title"], ev["category"], ev["venue"], ev_date, total, total),
                    )
                    event_id = cur.fetchone()[0]
                    rows = []
                    for tier_name, prefix, count, price in ev["tiers"]:
                        for idx in range(1, count + 1):
                            rows.append((event_id, f"{prefix}-{idx:02d}", tier_name, price, "available"))
                    cur.executemany(
                        """
                        INSERT INTO tickets (event_id, seat_label, tier, price, status)
                        VALUES (%s, %s, %s, %s, %s)
                        """,
                        rows,
                    )
                print(f"Seeded {len(SEED_EVENTS)} events and their ticket inventory.")
            else:
                print(f"Events table already has {event_count} row(s); skipping seed.")


if __name__ == "__main__":
    target_dsn = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_DSN
    run_migration(target_dsn)
