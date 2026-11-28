# Entity-Relationship Diagram (ERD) — `ticket_booking`

## Mermaid ERD

```mermaid
erDiagram
    USERS {
        UUID user_id PK "DEFAULT gen_random_uuid()"
        STRING name "NOT NULL"
        STRING email UK "UNIQUE NOT NULL"
        STRING password_hash "NULL (salted scrypt)"
        TIMESTAMP created_at "DEFAULT now()"
    }

    EVENTS {
        UUID event_id PK "DEFAULT gen_random_uuid()"
        STRING title "NOT NULL"
        STRING category "NOT NULL"
        STRING venue "NOT NULL"
        TIMESTAMP event_date "NOT NULL"
        INT total_tickets "CHECK (> 0)"
        INT available_tickets "CHECK (0 <= available <= total)"
        TIMESTAMP created_at "DEFAULT now()"
    }

    TICKETS {
        UUID ticket_id PK "DEFAULT gen_random_uuid()"
        UUID event_id FK "NOT NULL -> events(event_id) ON DELETE CASCADE"
        STRING seat_label "NOT NULL"
        STRING tier "NOT NULL"
        DECIMAL price "CHECK (>= 0)"
        STRING status "CHECK IN ('available','pending','booked')"
        TIMESTAMP created_at "DEFAULT now()"
    }

    BOOKINGS {
        UUID booking_id PK "DEFAULT gen_random_uuid()"
        UUID user_id FK "NOT NULL -> users(user_id)"
        UUID ticket_id FK "NOT NULL -> tickets(ticket_id) [Unique while active]"
        STRING idempotency_key UK "UNIQUE NOT NULL"
        STRING booking_status "CHECK IN ('pending','completed','failed')"
        INT serving_node "CockroachDB gateway node_id"
        INT retries "Serialization retry count"
        TIMESTAMP booking_time "DEFAULT now()"
    }

    USERS ||--o{ BOOKINGS : "places"
    EVENTS ||--|{ TICKETS : "contains"
    TICKETS ||--o| BOOKINGS : "reserved by (1 active booking max)"
```

## Distributed Design Rationale (CockroachDB v23.1)

1. **UUID Primary Keys (`gen_random_uuid()`)**: Avoid sequential integer write hotspots on a single Raft range; inserts scatter evenly across ranges and nodes.
2. **Idempotency Enforcement (`bookings.idempotency_key UNIQUE`)**: Network timeouts or client/retry-loop replays return the original booking without double-decrementing `events.available_tickets`.
3. **Database-Level Double-Booking Prevention (`idx_bookings_active_ticket`)**: Partial unique index on `bookings(ticket_id) WHERE booking_status != 'failed'` guarantees at most one active/completed booking per ticket even under concurrent contention.
4. **Covering Secondary Index (`idx_tickets_event_status`)**: Serves event seat lookups (`WHERE event_id = ... AND status = 'available'`) with `STORING (seat_label, tier, price)` to avoid extra primary-key point lookups.
5. **3-Node Raft Replication**: With 3 nodes (`26257`, `26258`, `26259`), CockroachDB defaults to replication factor `3`, maintaining read/write quorum (`2/3`) if any single node goes offline.
