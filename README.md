# Royal Pass — Distributed Ticket Booking System

> **Course:** Distributed Database Systems (Fall 2026) — Faculty of Computers and Data Sciences, Alexandria University  
> **Instructors:** Prof. Dr. Hatem • **TAs:** Eng. Zeina Sherif, Eng. Aly Sewelam  
> **Repository:** https://github.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking  
> **Core Stack:** CockroachDB `v23.1.0` (3-Node Cluster) • TCP Round-Robin Load Balancer (`:26250` / `:8088`) • Python `psycopg3` • Next.js 16 (Material Design 3)

**Royal Pass** is a fault-tolerant distributed ticket booking platform designed to withstand high-concurrency seat contention, duplicate retry storms, network disconnects, and single-node outages while preserving strict **SERIALIZABLE** consistency and **zero double-booking** guarantees.

---

## Table of Contents

1. [System Architecture & Live Topology](#1-system-architecture--live-topology)
2. [Database Design: ERD & Relational Schema](#2-database-design-erd--relational-schema)
3. [Fault Tolerance & Transaction Resilience](#3-fault-tolerance--transaction-resilience)
4. [Live Application & Telemetry Screens](#4-live-application--telemetry-screens)
5. [Stress & Failover Verification Results](#5-stress--failover-verification-results)
6. [Project Structure & Quick Start](#6-project-structure--quick-start)

---

## 1. System Architecture & Live Topology

```text
   Next.js 16 M3 App (:3000)   │   Python CLI & REST API (:8090)   │   SQL Inspector (:5050)
   ────────────────────────────┴───────────────────────────────────┴────────────────────────
                                                │ SQL over TCP (:26250)
                                                ▼
                      ┌───────────────────────────────────────────────────┐
                      │  TCP Round-Robin Load Balancer (lb_proxy.py)      │
                      │  Listen :26250 • Health Checks (1s) • UI :8088    │
                      └──────────┬──────────────────────┬─────────────────┘
                                 │                      │
                                 ▼                      ▼
                     ┌───────────────────┐  ┌───────────────────┐  ┌───────────────────┐
                     │ CockroachDB Node1 │◄►│ CockroachDB Node2 │◄►│ CockroachDB Node3 │
                     │ :26257 / UI :8080 │  │ :26258 / UI :8081 │  │ :26259 / UI :8082 │
                     └───────────────────┘  └───────────────────┘  └───────────────────┘
                                  └─── Raft 3x Consensus (2/3 Live Quorum) ───┘
```

### Live Mission Control Topology (`:4000`)

![Mission Control Distributed Topology](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/01-mission-control-topology.jpg)

*Mission Control orchestrating all 3 live CockroachDB nodes (`:26257`, `:26258`, `:26259`), the TCP Round-Robin Load Balancer (`:26250`), Next.js App (`:3000`), Python `psycopg3` API (`:8090`), and SQL Dashboard (`:5050`) with active 3x Raft replication.*

---

## 2. Database Design: ERD & Relational Schema

### 2.1 Conceptual Entity-Relationship Diagram (Chen ERD)

![Royal Pass Conceptual Chen ERD](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/ERD.svg)

### 2.2 Logical & Relational Schema Diagram

![Royal Pass Relational Database Schema](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/Ticket%20Booking%20Schema.svg)

### 2.3 Distributed Schema Highlights (`db/schema.sql`)

| Design Pattern | Implementation in `db/schema.sql` | Distributed Benefit |
|---|---|---|
| **Anti-Hotspot Primary Keys** | `UUID PRIMARY KEY DEFAULT gen_random_uuid()` on all 4 tables | Scatters inserts across Raft key ranges instead of contending on sequential integer tails |
| **Double-Booking Prevention** | `CREATE UNIQUE INDEX idx_bookings_active_ticket ON bookings (ticket_id) WHERE booking_status != 'failed'` | Guarantees at most **1 active booking per seat** at the storage layer |
| **Idempotent Retries** | `idempotency_key STRING UNIQUE NOT NULL` in `bookings` | Replayed requests return the committed booking without double-decrementing stock |
| **Inventory Invariants** | `CHECK (total_tickets > 0)`, `CHECK (available_tickets >= 0)`, `CHECK (available_tickets <= total_tickets)` | Enforces zero overselling across concurrent `SERIALIZABLE` transactions |
| **Covering Index** | `idx_tickets_event_status ON tickets (event_id, status) STORING (seat_label, tier, price)` | Resolves available seat queries directly from the secondary index |
| **Execution Telemetry** | `serving_node INT NULL`, `retries INT NOT NULL DEFAULT 0` | Audits which cluster node handled checkout (`crdb_internal.node_id()`) and `40001` retry count |

<details>
<summary><strong>View Full CockroachDB DDL (db/schema.sql)</strong></summary>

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

## 3. Fault Tolerance & Transaction Resilience

Implemented symmetrically across **Python (`backend/db.py`, `backend/booking_service.py`)** and **TypeScript (`web/src/lib/cockroach.ts`)**:

1. **Retry on Failed Serialization (`SQLSTATE 40001`)**:
   - CockroachDB runs transactions at `SERIALIZABLE` isolation by default.
   - Contention aborts (`40001` / `SerializationFailure` / transaction restart signals) roll back cleanly and retry up to **`max_retries = 8`** with truncated exponential backoff and random jitter (`min(0.5s, 0.02 * 2^min(r, 5)) + rand(5..25ms)`).
2. **Idempotent Sends (`idempotency_key`)**:
   - Step 1 inside `book_ticket` checks `WHERE bookings.idempotency_key = $1`; if already committed, it immediately returns the existing pass (`idempotent_replay: true`) without modifying `tickets` or `events`.
   - Concurrent `SQLSTATE 23505` collisions on `bookings_idempotency_key_key` are caught by the retry loop and safely converge onto the idempotency fast-path.
3. **Load Balancer & Multi-DSN Connection Failover**:
   - `load_balancer/lb_proxy.py` (cross-platform runtime mirror of `load_balancer/haproxy.cfg`) balances incoming SQL TCP connections round-robin on `:26250` while polling `GET /health?ready=1` every `1s`.
   - If the active socket or proxy endpoint drops (`OperationalError`, `ECONNREFUSED`, `57P01`, `08006`), the client rotates transparently across `[127.0.0.1:26250, 127.0.0.1:26257, 127.0.0.1:26258, 127.0.0.1:26259]`.

---

## 4. Live Application & Telemetry Screens

### 4.1 Authentication & Distributed Session (`:3000/login`)
Standalone Sign In / Sign Up screen backed by salted **`scrypt`** password hashes in `users.password_hash` and HMAC-SHA256 signed `HttpOnly` cookies (`royalpass_session`).

![Royal Pass Login Screen](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/04-royal-pass-login.png)

### 4.2 Event Discovery & Atomic Seat Checkout (`:3000/`)
Adaptive Material Design 3 workspace with collapsible navigation rail (`RP`), live cluster quorum indicator (`3/3`), category filters, seat tiers (`Orchestra`, `Balcony`, `Gallery`), and atomic checkout showing serving gateway node.

![Royal Pass Seat Checkout Screen](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/05-royal-pass-checkout.jpg)

### 4.3 TCP Load Balancer Web Stats Console (`:8088/stats`)
Live round-robin distribution across all 3 healthy CockroachDB backends (`48` / `46` / `47` connections — `34%` / `33%` / `33%` share across `141` routed sockets, `0` failovers), Sent/Recv byte counters, and paginated traffic stream.

![Load Balancer Stats Dashboard](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/02-load-balancer-stats.jpg)

### 4.4 SQL Inspector & Raft Quorum Flow (`:5050`)
Multi-node PostgreSQL/CockroachDB dashboard inspecting `ticket_booking` (`4` tables, `171` rows, `SERIALIZABLE` gateway routing via `Node #3` across the `3/3` Raft quorum).

![SQL Dashboard & Raft Flow](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/03-sql-dashboard-raft.png)

---

## 5. Stress & Failover Verification Results

### 5.1 Live Multi-Endpoint Connection Failover (`tests/failover_test.py`)
Prepends unreachable dead ports (`26299`, `26298`) ahead of the cluster endpoints and verifies automatic failover back to the live gateway (`failovers_handled: 2`, recovered cleanly on `Node #1`, `events_read: 6`).

![Multi-Endpoint Failover Verification](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/07-multi-endpoint-failover.jpg)

### 5.2 Live Node-2 Shutdown & Raft Quorum Chaos Demo (`--chaos-loop`)
Stopping CockroachDB Node 2 (`:26258`) triggers health-check eviction in the Load Balancer while transactions keep succeeding seamlessly across the remaining 2 nodes (`serving_node: 3`, `retries: 0`, `exit=0`), followed by Node 2 rejoining Raft automatically.

![Live Node-2 Chaos Failover Test](https://raw.githubusercontent.com/AbdoAhmedAbdelmonem/royal-pass-ticket-booking/main/docs/assets/06-chaos-node2-failover.jpg)

### 5.3 Full Automated Concurrency Suite (`tests/load_test.py`)
Run against the live 3-node cluster to validate all three concurrency proofs (with automatic cleanup of temporary `[LOADTEST]` records):
- **Concurrent Insertions**: `12` parallel threads inserting users across `>= 2` (all 3) cluster nodes.
- **High-Contention Booking Race**: `25` parallel workers competing for `10` seats -> strictly `10` booked, `15` sold-out rejected, `0` remaining, `0` double-bookings.
- **Idempotency Storm**: `10` concurrent identical requests against `5` seats -> strictly `1` canonical booking committed and `4` seats remaining.

---

## 6. Project Structure & Quick Start

```text
├── backend/
│   ├── db.py                  # psycopg3 SERIALIZABLE 40001 retry + multi-node failover
│   ├── booking_service.py     # Core transactional booking, idempotency, telemetry queries
│   ├── cli.py                 # CLI commands (cluster, events, tickets, create-user, book, bookings)
│   └── server.py              # Standalone HTTP JSON API (:8090)
├── db/
│   ├── schema.sql             # Full CockroachDB v23.1 DDL & constraints
│   ├── migrate_and_seed.py    # Idempotent migration + sample users/events/tickets seed
│   └── erd.md                 # Mermaid ER documentation
├── load_balancer/
│   ├── haproxy.cfg            # Production HAProxy 3.4 round-robin config
│   ├── lb_proxy.py            # Asyncio TCP Load Balancer (:26250) + stats HTTP server (:8088)
│   └── stats.html             # Live paginated web stats UI for :8088/stats
├── tests/
│   ├── load_test.py           # 12-thread inserts, 25-worker contention race, 10x idempotency
│   └── failover_test.py       # Unreachable endpoint failover & live --chaos-loop workload
├── web/                       # Next.js 16 + Material Design 3 + Framer Motion UI (:3000)
├── control_center.py          # Mission Control orchestrator (:4000) + Launch-Control-Center.bat
├── db_dashboard.py            # PostgreSQL / CockroachDB SQL Dashboard (:5050)
└── docs/
    ├── ERD.svg                    # Conceptual Chen ERD vector diagram
    ├── Ticket Booking Schema.svg  # Logical Relational Schema diagram
    ├── REPORT.md                  # Full technical project report
    └── assets/                    # Captured live UI & stress-test screenshots
```

### Run Everything in One Click

```powershell
.\Launch-Control-Center.bat
```

Or run the Python test suite manually against the running cluster:

```powershell
.\.venv\Scripts\python.exe db\migrate_and_seed.py
.\.venv\Scripts\python.exe backend\cli.py cluster
.\.venv\Scripts\python.exe tests\load_test.py
.\.venv\Scripts\python.exe tests\failover_test.py
.\.venv\Scripts\python.exe tests\failover_test.py --chaos-loop
```
