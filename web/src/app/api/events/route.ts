import { NextResponse } from "next/server";
import { listEvents, runWithRetry } from "@/lib/cockroach";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { data, meta } = await listEvents();
    return NextResponse.json({ ok: true, events: data, meta });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load events";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      title?: string;
      category?: string;
      venue?: string;
      eventDate?: string;
      ticketCount?: number;
      price?: number;
    };

    const title = body.title?.trim();
    const category = body.category?.trim() || "Conference";
    const venue = body.venue?.trim() || "Alexandria Arena";
    const count = Math.max(1, Math.min(50, Number(body.ticketCount ?? 12)));
    const price = Math.max(10, Number(body.price ?? 250));
    const eventDate = body.eventDate
      ? new Date(body.eventDate).toISOString()
      : new Date(Date.now() + 10 * 86400_000).toISOString();

    if (!title) {
      return NextResponse.json({ ok: false, error: "Event title is required" }, { status: 400 });
    }

    const { data, meta } = await runWithRetry(async (client) => {
      const ev = await client.query<{ event_id: string }>(
        `
        INSERT INTO events (title, category, venue, event_date, total_tickets, available_tickets)
        VALUES ($1, $2, $3, $4, $5, $5)
        RETURNING event_id::text
        `,
        [title, category, venue, eventDate, count]
      );
      const eventId = ev.rows[0].event_id;

      for (let i = 1; i <= count; i++) {
        await client.query(
          `
          INSERT INTO tickets (event_id, seat_label, tier, price, status)
          VALUES ($1, $2, $3, $4, 'available')
          `,
          [eventId, `S-${String(i).padStart(2, "0")}`, i <= Math.ceil(count * 0.25) ? "VIP" : "Standard", i <= Math.ceil(count * 0.25) ? price * 1.8 : price]
        );
      }

      return { event_id: eventId, title, total_tickets: count };
    });

    return NextResponse.json({ ok: true, event: data, meta }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create event";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
