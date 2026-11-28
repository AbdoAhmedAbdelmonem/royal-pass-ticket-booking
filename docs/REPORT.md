# Royal Pass — Distributed Ticket Booking System (Technical Report)

**Course:** Distributed Database Systems (Fall 2026)  
**Institution:** Faculty of Computers and Data Sciences, Alexandria University  
**Professor:** Prof. Dr. Hatem  
**Teaching Assistants:** Eng. Zeina Sherif, Eng. Aly Sewelam  
**Database Engine:** CockroachDB `v23.1.0` (3-Node Cluster with 3x Raft Replication)  

---

## 0. Project Links & Team Members

- **GitHub Repository:** https://github.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking
- **Submission Date:** `[INSERT SUBMISSION DATE — e.g., December 2026]`

| # | Student Name | Student ID | Role / Contributions |
|---|---|---|---|
| 1 | `[Team Member 1 Name]` | `[ID]` | CockroachDB 3-Node Cluster, Schema & Chen ERD Design |
| 2 | `[Team Member 2 Name]` | `[ID]` | TCP Round-Robin Load Balancer (`lb_proxy.py` & `haproxy.cfg`) & `:8088/stats` UI |
| 3 | `[Team Member 3 Name]` | `[ID]` | Python `psycopg3` Backend, `40001` Retry/Failover & CLI / REST API |
| 4 | `[Team Member 4 Name]` | `[ID]` | Next.js 16 M3 Web UI, `scrypt` Auth & Cluster Lab |
| 5 | `[Team Member 5 Name]` | `[ID]` | Stress & Chaos Testing (`load_test.py`, `failover_test.py`) |
| 6 | `[Team Member 6 Name]` | `[ID]` | SQL Dashboard (`:5050`), Mission Control (`:4000`) & Documentation |

---

## 1. Executive Summary & System Overview

**Royal Pass** is a fault-tolerant distributed ticket booking platform built on a **3-node CockroachDB (`v23.1`)** cluster. Ticket booking is a classic high-contention workload: multiple buyers concurrently claim limited seats while network drops or node outages can occur mid-transaction.

The system guarantees **zero double-bookings**, **no inventory overselling**, **idempotent retry safety**, and **uninterrupted availability under single-node failure** across three tiers:

1. **Distributed Storage Cluster (CockroachDB `v23.1.0`)**: Three nodes (`:26257`, `:26258`, `:26259`; Admin UI `:8080–:8082`) replicating key ranges 3x via **Raft Consensus** under `SERIALIZABLE` isolation.
2. **Load Balancing & Health-Check Layer (`load_balancer/`)**: TCP round-robin proxy (`lb_proxy.py` + `haproxy.cfg`) listening on `127.0.0.1:26250`, probing `GET /health?ready=1` every `1s`, and exposing a paginated live web console at `http://127.0.0.1:8088/stats`.
3. **Resilient Application Clients & Consoles**:
   - **Royal Pass Web App (`web/`, `:3000`)**: Next.js 16 + Material Design 3 + Framer Motion UI with `scrypt` + HMAC-SHA256 `royalpass_session` auth, seat checkout, and interactive Cluster Lab.
   - **Python `psycopg3` Backend, CLI & REST API (`backend/`, `:8090`)**: Shared retry & failover semantics.
   - **Mission Control (`:4000`) & SQL Dashboard (`:5050`)**: 1-click cluster lifecycle control, node chaos demo, and live multi-node SQL inspector.

---

## 2. Distributed Cluster Architecture & Live Topology

```text
   Next.js 16 M3 App (:3000)   │   Python CLI & REST API (:8090)   │   SQL Inspector (:5050)
   ────────────────────────────┴───────────────────────────────────┴────────────────────────
                                                │ SQL over TCP (:26250)
                                                ▼
                      ┌───────────────────────────────────────────────────┐
                      │  TCP Round-Robin Load Balancer (:26250 / :8088)   │
                      │  lb_proxy.py / haproxy.cfg                        │
                      │  Health Probe: GET /health?ready=1 (every 1s)     │
                      └──────────┬──────────────────────┬─────────────────┘
                                 │                      │
                                 ▼                      ▼
                     ┌───────────────────┐  ┌───────────────────┐  ┌───────────────────┐
                     │ CockroachDB Node1 │◄►│ CockroachDB Node2 │◄►│ CockroachDB Node3 │
                     │ :26257 / UI :8080 │  │ :26258 / UI :8081 │  │ :26259 / UI :8082 │
                     └───────────────────┘  └───────────────────┘  └───────────────────┘
                                  └─── Raft 3x Consensus (2/3 Live Quorum) ───┘
```

### Live Mission Control Topology (`http://127.0.0.1:4000`)

![Mission Control Live Topology](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/01-mission-control-topology.jpg)

### Live TCP Load Balancer Telemetry (`http://127.0.0.1:8088/stats`)

![Load Balancer Live Stats Console](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/02-load-balancer-stats.jpg)

Observed live traffic distribution across `141` routed sockets (`3.3/s`, `0` failovers):
- `cockroach1 (#1)`: `48` connections (`34%`, `26.3 KB` Sent / `74.3 KB` Recv)
- `cockroach2 (#2)`: `46` connections (`33%`, `16.3 KB` Sent / `46.6 KB` Recv)
- `cockroach3 (#3)`: `47` connections (`33%`, `20.2 KB` Sent / `64.1 KB` Recv)

---

## 3. Entity-Relationship Diagram (ERD) & Distributed Schema Design

### 3.1 Conceptual Chen ERD

![Conceptual Chen ERD Diagram](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/ERD.svg)

- **`EVENTS (1) — HAS — (N) TICKETS`**: Each event owns multiple individually selectable seats (`ON DELETE CASCADE`).
- **`USERS (1) — MAKES — (N) BOOKINGS`**: Each registered user places zero or more bookings via `user_id`.
- **`TICKETS (1) — RESERVED_IN — (1 Active / N History) BOOKINGS`**: Enforces strictly **1 active booking per ticket** via partial unique index `idx_bookings_active_ticket` (`WHERE booking_status != 'failed'`), while permitting historical `'failed'` status extension in DDL.

### 3.2 Logical & Relational Schema Diagram

![Logical Relational Database Schema](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/Ticket%20Booking%20Schema.svg)

### 3.3 Distributed Design Rationale (`db/schema.sql`)

| Design Choice | Implementation | Distributed Database Advantage |
|---|---|---|
| **UUID Primary Keys** | `UUID PRIMARY KEY DEFAULT gen_random_uuid()` | Prevents sequential integer write hotspots; spreads inserts uniformly across Raft ranges. |
| **Partial Unique Index** | `CREATE UNIQUE INDEX idx_bookings_active_ticket ON bookings (ticket_id) WHERE booking_status != 'failed'` | Storage-level protection against concurrent double-booking. |
| **Unique Idempotency Key** | `idempotency_key STRING UNIQUE NOT NULL` | Ensures client/network retries return the committed booking cleanly without deducting stock twice. |
| **Bounded Inventory `CHECK`** | `total_tickets > 0`, `available_tickets >= 0`, `available_tickets <= total_tickets` | Guarantees zero negative or oversold inventory under all schedules. |
| **Covering Secondary Index** | `idx_tickets_event_status ON tickets (event_id, status) STORING (seat_label, tier, price)` | Resolves available seat queries directly from the index without extra KV point lookups. |

<details>
<summary><strong>Full CockroachDB Schema DDL (db/schema.sql)</strong></summary>

```sql
CREATE DATABASE IF NOT EXISTS ticket_booking;
USE ticket_booking;

CREATE TABLE IF NOT EXISTS users (
    user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name STRING NOT NULL,
    email STRING UNIQUE NOT NULL,
    password_hash STRING NULL,
    created_at TIMESTAMP DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
    event_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title STRING NOT NULL,
    category STRING NOT NULL DEFAULT 'Conference',
    venue STRING NOT NULL DEFAULT 'Main Arena',
    event_date TIMESTAMP NOT NULL,
    total_tickets INT NOT NULL CHECK (total_tickets > 0),
    available_tickets INT NOT NULL CHECK (available_tickets >= 0),
    created_at TIMESTAMP DEFAULT now(),
    CONSTRAINT check_events_inventory_bounds CHECK (available_tickets <= total_tickets)
);

CREATE TABLE IF NOT EXISTS tickets (
    ticket_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id UUID NOT NULL REFERENCES events(event_id) ON DELETE CASCADE,
    seat_label STRING NOT NULL DEFAULT 'GA',
    tier STRING NOT NULL DEFAULT 'Standard',
    price DECIMAL(10, 2) NOT NULL CHECK (price >= 0),
    status STRING NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'pending', 'booked')),
    created_at TIMESTAMP DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tickets_event_status
    ON tickets (event_id, status)
    STORING (seat_label, tier, price);

CREATE TABLE IF NOT EXISTS bookings (
    booking_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(user_id),
    ticket_id UUID NOT NULL REFERENCES tickets(ticket_id),
    idempotency_key STRING UNIQUE NOT NULL,
    booking_status STRING NOT NULL DEFAULT 'completed' CHECK (booking_status IN ('pending', 'completed', 'failed')),
    serving_node INT NULL,
    retries INT NOT NULL DEFAULT 0,
    booking_time TIMESTAMP DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bookings_active_ticket
    ON bookings (ticket_id)
    WHERE booking_status != 'failed';

CREATE INDEX IF NOT EXISTS idx_bookings_user_time
    ON bookings (user_id, booking_time DESC)
    STORING (ticket_id, booking_status, idempotency_key, serving_node, retries);

CREATE INDEX IF NOT EXISTS idx_events_date
    ON events (event_date ASC);
```

</details>

---

## 4. Failed Transaction Handling & Fault Tolerance

Implemented identically in `backend/db.py` (`psycopg3`) and `web/src/lib/cockroach.ts` (`pg`):

1. **Retry on Failed Serialization (`SQLSTATE 40001`)**:
   - Aborted conflicting `SERIALIZABLE` transactions roll back cleanly and retry up to `max_retries = 8` using exponential backoff + random jitter:
     - Python: `min(0.5, 0.02 * (2 ** min(retries, 5))) + random.uniform(0.005, 0.025)` seconds.
     - TypeScript: `min(450, 20 * 2 ** min(retries, 5)) + Math.random() * 25` ms.
2. **Idempotent Sends (`idempotency_key`)**:
   - Inside `book_ticket`, step 1 queries `WHERE bookings.idempotency_key = $1`; existing records return immediately (`idempotent_replay: true`) without altering seats or counters. Parallel `23505` unique races retry into this fast-path.
3. **Connection Failover & Health Checks**:
   - Primary traffic enters `:26250`, where `lb_proxy.py` removes unreachable nodes within 1s via `/health?ready=1`.
   - On client socket errors (`OperationalError`, `ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `57P01`), `run_with_retry` automatically rotates across `[26250, 26257, 26258, 26259]`.

---

## 5. Live Application & Inspector Screens

### 5.1 Royal Pass Session Authentication (`:3000/login`)
Standalone Login / Sign Up flow using salted `scrypt` hashing in CockroachDB and signed `HttpOnly` `royalpass_session` cookies.

![Royal Pass Authentication UI](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/04-royal-pass-login.png)

### 5.2 Seat Selection & Atomic Checkout (`:3000/`)
Material Design 3 workspace with collapsible Navigation Rail (`RP`), live gateway telemetry (`Last Gateway Node #2`), event category filter chips, and seat availability grid.

![Royal Pass Seat Checkout UI](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/05-royal-pass-checkout.jpg)

### 5.3 PostgreSQL / CockroachDB SQL Dashboard (`:5050`)
Live SQL inspector showing `ticket_booking (root)` across `3/3` cluster nodes (`4` replicated tables, `171` total rows, `SERIALIZABLE` gateway routing).

![SQL Dashboard Raft Flow](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/03-sql-dashboard-raft.png)

---

## 6. Stress Test Cases & Observed Outputs

### 6.1 Automated Multi-Endpoint Connection Failover (`tests/failover_test.py`)
Prepends unreachable dead ports (`26299`, `26298`) before the live cluster endpoints and confirms transparent failover recovery:

![Multi-Endpoint Failover Output](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/07-multi-endpoint-failover.jpg)

Observed result from live run:
```json
{
  "ok": true,
  "failovers_handled": 2,
  "recovered_dsn": "postgresql://root@127.0.0.1:26250/ticket_booking?sslmode=disable",
  "serving_node": 1,
  "duration_ms": 4086.93,
  "events_read": 6
}
```

### 6.2 Live Node-2 Chaos Failure & Quorum Recovery
Stopping CockroachDB Node 2 (`:26258`) triggers automatic LB isolation while SQL queries keep succeeding seamlessly (`serving_node: 3`, `retries: 0`, `failovers: 0`, `exit=0`), then Node 2 restarts and rejoins Raft cleanly:

![Live Node-2 Chaos Failover Output](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/06-chaos-node2-failover.jpg)

### 6.3 Automated Concurrency Suite (`tests/load_test.py`)
Run `.\.venv\Scripts\python.exe tests\load_test.py` against the active cluster to verify:
- **12-Worker Concurrent Insertions**: Spreads inserts across `>= 2` (all 3) cluster nodes.
- **25-Worker High-Contention Booking Race (10 tickets)**: Exactly `10` succeed, `15` reject safely as sold out, `available_tickets == 0`, `0` double-bookings.
- **10-Worker Parallel Idempotency Storm (5 tickets)**: Strictly `1` booking committed, `4` remaining tickets.

*(Optional: run `tests\load_test.py` and paste the JSON summary here if you want raw benchmark timings alongside the chaos & failover proofs above.)*

---

## 7. References

- CockroachDB Transaction Retry Error Reference: `https://www.cockroachlabs.com/docs/stable/transaction-retry-error-reference`
- CockroachDB Transaction Retry Code Example: `https://www.cockroachlabs.com/docs/stable/transaction-retry-error-example`
- Psycopg 3 Transactions & Errors: `https://www.psycopg.org/psycopg3/docs/basic/transactions.html` | `https://www.psycopg.org/psycopg3/docs/api/errors.html`
- HAProxy 3.4 Introduction: `https://docs.haproxy.org/3.4/intro.html`
- Raft Consensus Visualization: `https://raft.github.io/`
