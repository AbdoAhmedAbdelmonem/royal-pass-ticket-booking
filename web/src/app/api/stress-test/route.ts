import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { bookTicket, listEvents, listUsers } from "@/lib/cockroach";

export const dynamic = "force-dynamic";

/**
 * Execute a controlled parallel booking burst or idempotency replay wave directly
 * against CockroachDB via the Load Balancer, returning per-request node/retry traces.
 */
export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      eventId?: string;
      concurrency?: number;
      mode?: "contention" | "idempotency";
    };

    const concurrency = Math.max(2, Math.min(24, Number(body.concurrency ?? 8)));
    const mode = body.mode === "idempotency" ? "idempotency" : "contention";

    const [{ data: events }, { data: users }] = await Promise.all([
      listEvents(),
      listUsers(),
    ]);

    if (users.length === 0 || events.length === 0) {
      return NextResponse.json(
        { ok: false, error: "Need at least 1 seeded user and 1 event." },
        { status: 400 }
      );
    }

    const targetEvent =
      events.find((e) => e.event_id === body.eventId) ??
      events.find((e) => e.available_tickets > 0) ??
      events[0];

    const sharedKey = mode === "idempotency" ? `idem-wave-${crypto.randomUUID()}` : null;
    const beforeAvail = targetEvent.available_tickets;
    const t0 = performance.now();

    const results = await Promise.all(
      Array.from({ length: concurrency }, async (_, idx) => {
        const user = users[idx % users.length];
        const key = sharedKey ?? `stress-${crypto.randomUUID()}`;
        try {
          const { data, meta } = await bookTicket({
            userId: user.user_id,
            eventId: targetEvent.event_id,
            idempotencyKey: key,
          });
          return {
            worker: idx + 1,
            ok: true,
            bookingId: data.booking_id,
            seatLabel: data.seat_label,
            idempotentReplay: Boolean(data.idempotent_replay),
            servingNode: meta.servingNode,
            retries: meta.retries,
            failovers: meta.failovers,
            durationMs: meta.durationMs,
          };
        } catch (err) {
          return {
            worker: idx + 1,
            ok: false,
            error: err instanceof Error ? err.message : "Failed",
            servingNode: null,
            retries: 0,
            failovers: 0,
            durationMs: 0,
          };
        }
      })
    );

    const { data: afterEvents } = await listEvents();
    const updatedEvent = afterEvents.find((e) => e.event_id === targetEvent.event_id);
    const totalDurationMs = Math.round((performance.now() - t0) * 100) / 100;

    return NextResponse.json({
      ok: true,
      mode,
      eventTitle: targetEvent.title,
      beforeAvailable: beforeAvail,
      afterAvailable: updatedEvent?.available_tickets ?? beforeAvail,
      totalDurationMs,
      summary: {
        succeededNew: results.filter((r) => r.ok && !r.idempotentReplay).length,
        idempotentReplays: results.filter((r) => r.ok && r.idempotentReplay).length,
        rejectedSoldOutOrError: results.filter((r) => !r.ok).length,
        totalSerializationRetries: results.reduce((sum, r) => sum + (r.retries || 0), 0),
        totalFailovers: results.reduce((sum, r) => sum + (r.failovers || 0), 0),
      },
      results,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Stress test failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
