import crypto from "node:crypto";
import { Client } from "pg";

export interface TxMeta {
  servingNode: number | null;
  dsnUsed: string;
  retries: number;
  failovers: number;
  durationMs: number;
}

export interface EventSummary {
  event_id: string;
  title: string;
  category: string;
  venue: string;
  event_date: string;
  total_tickets: number;
  available_tickets: number;
  min_price: number;
  max_price: number;
}

export interface TicketItem {
  ticket_id: string;
  event_id: string;
  seat_label: string;
  tier: string;
  price: number;
  status: "available" | "pending" | "booked";
  created_at: string;
}

export interface UserItem {
  user_id: string;
  name: string;
  email: string;
  created_at: string;
}

export interface BookingRecord {
  booking_id: string;
  user_id: string;
  user_name?: string;
  user_email?: string;
  ticket_id: string;
  seat_label: string;
  tier: string;
  price: number;
  event_id: string;
  event_title: string;
  venue?: string;
  event_date?: string;
  idempotency_key: string;
  booking_status: "pending" | "completed" | "failed";
  serving_node: number | null;
  retries: number;
  booking_time: string;
  idempotent_replay?: boolean;
  remaining_tickets?: number;
}

const PRIMARY_LB_DSN =
  process.env.DATABASE_URL ??
  "postgresql://root@127.0.0.1:26250/ticket_booking?sslmode=disable";

const FAILOVER_DSNS = Array.from(
  new Set([
    PRIMARY_LB_DSN,
    "postgresql://root@127.0.0.1:26257/ticket_booking?sslmode=disable",
    "postgresql://root@127.0.0.1:26258/ticket_booking?sslmode=disable",
    "postgresql://root@127.0.0.1:26259/ticket_booking?sslmode=disable",
  ])
);

const LB_STATS_URL = process.env.LB_STATS_URL ?? "http://127.0.0.1:8088/stats";

function normalizeDsn(dsn: string): string {
  // Replace localhost with 127.0.0.1 to avoid Windows IPv6 ::1 4-second connect stall.
  return dsn.replace("@localhost:", "@127.0.0.1:");
}

function isRetryableSerializationError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: string }).code ?? "") : "";
  if (code === "40001") return true;
  const msg = "message" in err ? String((err as { message?: string }).message ?? "").toLowerCase() : "";
  if (code === "23505" && msg.includes("idempotency_key")) return true;
  return msg.includes("restart transaction") || msg.includes("retry_serializable") || msg.includes("40001");
}

function isConnectionError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: string }).code ?? "") : "";
  if (["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EPIPE", "57P01", "08006", "08003"].includes(code)) {
    return true;
  }
  const msg = "message" in err ? String((err as { message?: string }).message ?? "").toLowerCase() : "";
  return (
    msg.includes("connection terminated") ||
    msg.includes("econnrefused") ||
    msg.includes("econnreset") ||
    msg.includes("connect etimedout")
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Execute a CockroachDB SERIALIZABLE transaction through the TCP load balancer
 * with automatic 40001 serialization retries and multi-node failover.
 */
export async function runWithRetry<T>(
  fn: (client: Client, retryCount: number) => Promise<T>,
  maxRetries = 8
): Promise<{ data: T; meta: TxMeta }> {
  const t0 = performance.now();
  let retries = 0;
  let failovers = 0;
  let endpointIdx = 0;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < maxRetries + FAILOVER_DSNS.length * 2; attempt++) {
    const rawDsn = FAILOVER_DSNS[endpointIdx % FAILOVER_DSNS.length];
    const dsn = normalizeDsn(rawDsn);
    const client = new Client({
      connectionString: dsn,
      connectionTimeoutMillis: 1500,
      statement_timeout: 2500,
      query_timeout: 3000,
    });

    try {
      await client.connect();
      await client.query("BEGIN");
      const nodeRes = await client.query<{ node_id: number }>(
        "SELECT crdb_internal.node_id()::int4 AS node_id"
      );
      const servingNode = nodeRes.rows[0]?.node_id != null ? Number(nodeRes.rows[0].node_id) : null;

      const data = await fn(client, retries);
      await client.query("COMMIT");

      return {
        data,
        meta: {
          servingNode,
          dsnUsed: rawDsn,
          retries,
          failovers,
          durationMs: Math.round((performance.now() - t0) * 100) / 100,
        },
      };
    } catch (err) {
      lastError = err;
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback failures on broken sockets
      }

      if (isRetryableSerializationError(err)) {
        if (retries >= maxRetries) throw err;
        retries += 1;
        const backoff = Math.min(450, 20 * 2 ** Math.min(retries, 5)) + Math.random() * 25;
        await sleep(backoff);
        continue;
      }

      if (isConnectionError(err)) {
        if (failovers >= FAILOVER_DSNS.length * 2) throw err;
        failovers += 1;
        endpointIdx += 1;
        await sleep(25);
        continue;
      }

      throw err;
    } finally {
      await client.end().catch(() => {});
    }
  }

  throw lastError ?? new Error("CockroachDB transaction retry loop exhausted");
}

export async function listEvents() {
  return runWithRetry(async (client) => {
    const res = await client.query<EventSummary>(
      `
      SELECT
        e.event_id::text,
        e.title,
        e.category,
        e.venue,
        e.event_date::text,
        e.total_tickets::int,
        e.available_tickets::int,
        COALESCE(MIN(t.price), 0)::float8 AS min_price,
        COALESCE(MAX(t.price), 0)::float8 AS max_price
      FROM events e
      LEFT JOIN tickets t ON t.event_id = e.event_id
      GROUP BY e.event_id
      ORDER BY e.event_date ASC
      `
    );
    return res.rows;
  });
}

export async function listEventTickets(eventId: string) {
  return runWithRetry(async (client) => {
    const res = await client.query<TicketItem>(
      `
      SELECT
        ticket_id::text,
        event_id::text,
        seat_label,
        tier,
        price::float8,
        status,
        created_at::text
      FROM tickets
      WHERE event_id = $1
      ORDER BY price DESC, seat_label ASC
      `,
      [eventId]
    );
    return res.rows;
  });
}

export async function listUsers() {
  return runWithRetry(async (client) => {
    const res = await client.query<UserItem>(
      "SELECT user_id::text, name, email, created_at::text FROM users ORDER BY created_at DESC"
    );
    return res.rows;
  });
}

export async function upsertUser(name: string, email: string) {
  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanName || !cleanEmail) {
    throw new Error("Name and email are required");
  }
  return runWithRetry(async (client) => {
    const res = await client.query<UserItem>(
      `
      INSERT INTO users (name, email)
      VALUES ($1, $2)
      ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
      RETURNING user_id::text, name, email, created_at::text
      `,
      [cleanName, cleanEmail]
    );
    return res.rows[0];
  });
}

export async function bookTicket(params: {
  userId: string;
  eventId: string;
  ticketId?: string | null;
  idempotencyKey?: string | null;
}) {
  const key = (params.idempotencyKey?.trim() || crypto.randomUUID()).trim();

  return runWithRetry(async (client, retryCount) => {
    // 1. Idempotency check: duplicate submissions return existing booking untouched.
    const existing = await client.query<BookingRecord>(
      `
      SELECT
        b.booking_id::text,
        b.user_id::text,
        b.ticket_id::text,
        b.idempotency_key,
        b.booking_status,
        b.serving_node::int,
        b.retries::int,
        b.booking_time::text,
        t.seat_label,
        t.tier,
        t.price::float8,
        e.event_id::text,
        e.title AS event_title,
        e.venue,
        e.event_date::text,
        e.available_tickets::int AS remaining_tickets
      FROM bookings b
      JOIN tickets t ON t.ticket_id = b.ticket_id
      JOIN events e ON e.event_id = t.event_id
      WHERE b.idempotency_key = $1
      `,
      [key]
    );

    if (existing.rows.length > 0) {
      return {
        ...existing.rows[0],
        idempotent_replay: true,
      };
    }

    // 2. Claim ticket atomically.
    let claimed: { ticket_id: string; event_id: string; seat_label: string; tier: string; price: number } | undefined;

    if (params.ticketId) {
      const upd = await client.query<{
        ticket_id: string;
        event_id: string;
        seat_label: string;
        tier: string;
        price: number;
      }>(
        `
        UPDATE tickets
        SET status = 'booked'
        WHERE ticket_id = $1 AND event_id = $2 AND status = 'available'
        RETURNING ticket_id::text, event_id::text, seat_label, tier, price::float8
        `,
        [params.ticketId, params.eventId]
      );
      claimed = upd.rows[0];
      if (!claimed) {
        throw new Error("Selected seat is already booked or unavailable.");
      }
    } else {
      const pick = await client.query<{ ticket_id: string }>(
        `
        SELECT ticket_id::text
        FROM tickets
        WHERE event_id = $1 AND status = 'available'
        ORDER BY price ASC, seat_label ASC
        LIMIT 1
        FOR UPDATE
        `,
        [params.eventId]
      );
      if (pick.rows.length === 0) {
        throw new Error("Event is sold out.");
      }
      const upd = await client.query<{
        ticket_id: string;
        event_id: string;
        seat_label: string;
        tier: string;
        price: number;
      }>(
        `
        UPDATE tickets
        SET status = 'booked'
        WHERE ticket_id = $1 AND status = 'available'
        RETURNING ticket_id::text, event_id::text, seat_label, tier, price::float8
        `,
        [pick.rows[0].ticket_id]
      );
      claimed = upd.rows[0];
      if (!claimed) {
        throw new Error("Seat reservation race lost; please try again.");
      }
    }

    // 3. Decrement inventory safely.
    const evUpd = await client.query<{
      title: string;
      venue: string;
      event_date: string;
      available_tickets: number;
    }>(
      `
      UPDATE events
      SET available_tickets = available_tickets - 1
      WHERE event_id = $1 AND available_tickets > 0
      RETURNING title, venue, event_date::text, available_tickets::int
      `,
      [params.eventId]
    );
    if (evUpd.rows.length === 0) {
      throw new Error("Event inventory exhausted.");
    }

    const nodeRes = await client.query<{ node_id: number }>(
      "SELECT crdb_internal.node_id()::int AS node_id"
    );
    const nodeId = nodeRes.rows[0]?.node_id ?? null;

    // 4. Insert booking record.
    const ins = await client.query<{
      booking_id: string;
      user_id: string;
      ticket_id: string;
      idempotency_key: string;
      booking_status: "pending" | "completed" | "failed";
      serving_node: number | null;
      retries: number;
      booking_time: string;
    }>(
      `
      INSERT INTO bookings (user_id, ticket_id, idempotency_key, booking_status, serving_node, retries)
      VALUES ($1, $2, $3, 'completed', $4, $5)
      RETURNING
        booking_id::text,
        user_id::text,
        ticket_id::text,
        idempotency_key,
        booking_status,
        serving_node::int,
        retries::int,
        booking_time::text
      `,
      [params.userId, claimed.ticket_id, key, nodeId, retryCount]
    );

    const ev = evUpd.rows[0];
    return {
      ...ins.rows[0],
      seat_label: claimed.seat_label,
      tier: claimed.tier,
      price: claimed.price,
      event_id: claimed.event_id,
      event_title: ev.title,
      venue: ev.venue,
      event_date: ev.event_date,
      remaining_tickets: ev.available_tickets,
      idempotent_replay: false,
    } satisfies BookingRecord;
  });
}

export async function listBookings(userId?: string | null, limit = 60) {
  return runWithRetry(async (client) => {
    if (userId) {
      const res = await client.query<BookingRecord>(
        `
        SELECT
          b.booking_id::text,
          b.user_id::text,
          u.name AS user_name,
          u.email AS user_email,
          b.ticket_id::text,
          t.seat_label,
          t.tier,
          t.price::float8,
          e.event_id::text,
          e.title AS event_title,
          e.venue,
          e.event_date::text,
          b.idempotency_key,
          b.booking_status,
          b.serving_node::int,
          b.retries::int,
          b.booking_time::text
        FROM bookings b
        JOIN users u ON u.user_id = b.user_id
        JOIN tickets t ON t.ticket_id = b.ticket_id
        JOIN events e ON e.event_id = t.event_id
        WHERE b.user_id = $1
        ORDER BY b.booking_time DESC
        LIMIT $2
        `,
        [userId, limit]
      );
      return res.rows;
    }

    const res = await client.query<BookingRecord>(
      `
      SELECT
        b.booking_id::text,
        b.user_id::text,
        u.name AS user_name,
        u.email AS user_email,
        b.ticket_id::text,
        t.seat_label,
        t.tier,
        t.price::float8,
        e.event_id::text,
        e.title AS event_title,
        e.venue,
        e.event_date::text,
        b.idempotency_key,
        b.booking_status,
        b.serving_node::int,
        b.retries::int,
        b.booking_time::text
      FROM bookings b
      JOIN users u ON u.user_id = b.user_id
      JOIN tickets t ON t.ticket_id = b.ticket_id
      JOIN events e ON e.event_id = t.event_id
      ORDER BY b.booking_time DESC
      LIMIT $1
      `,
      [limit]
    );
    return res.rows;
  });
}

export async function getClusterTelemetry() {
  const { data, meta } = await runWithRetry(async (client) => {
    const nodesRes = await client.query<{
      node_id: number;
      address: string;
      sql_address: string;
      build_tag: string;
      is_live: boolean;
      started_at: string;
    }>(
      `
      SELECT
        node_id::int4 AS node_id,
        address,
        sql_address,
        build_tag,
        is_live,
        started_at::text
      FROM crdb_internal.gossip_nodes
      ORDER BY node_id
      `
    );

    const rangesRes = await client.query<{
      table_name: string;
      range_id: number;
      lease_holder: number;
      replicas: number[];
      voting_replicas: number[];
      range_size_mb: number;
    }>(
      `
      SELECT
        table_name,
        range_id::int4 AS range_id,
        lease_holder::int4 AS lease_holder,
        replicas::int4[] AS replicas,
        voting_replicas::int4[] AS voting_replicas,
        range_size_mb::float8
      FROM [SHOW RANGES FROM DATABASE ticket_booking WITH DETAILS]
      ORDER BY table_name
      `
    );

    return {
      nodes: nodesRes.rows.map((n) => ({ ...n, node_id: Number(n.node_id) })),
      ranges: rangesRes.rows.map((r) => ({
        ...r,
        range_id: Number(r.range_id),
        lease_holder: Number(r.lease_holder),
        replicas: (r.replicas || []).map(Number),
        voting_replicas: (r.voting_replicas || []).map(Number),
      })),
    };
  });

  let loadBalancer: Record<string, unknown> | null = null;
  try {
    const res = await fetch(LB_STATS_URL, { cache: "no-store" });
    if (res.ok) {
      loadBalancer = (await res.json()) as Record<string, unknown>;
    }
  } catch {
    loadBalancer = null;
  }

  return {
    data: {
      ...data,
      loadBalancer,
    },
    meta,
  };
}
