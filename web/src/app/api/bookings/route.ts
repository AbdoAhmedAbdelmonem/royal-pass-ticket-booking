import { NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth";
import { bookTicket, listBookings } from "@/lib/cockroach";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser) {
      return NextResponse.json({
        ok: true,
        authenticated: false,
        bookings: [],
      });
    }
    const { data, meta } = await listBookings(sessionUser.user_id);
    return NextResponse.json({
      ok: true,
      authenticated: true,
      bookings: data,
      meta,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch bookings";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const sessionUser = await getSessionUser();
    if (!sessionUser) {
      return NextResponse.json(
        { ok: false, error: "Please sign in or create an account before booking." },
        { status: 401 }
      );
    }

    const body = (await request.json()) as {
      eventId?: string;
      ticketId?: string | null;
      idempotencyKey?: string | null;
    };

    if (!body.eventId) {
      return NextResponse.json(
        { ok: false, error: "eventId is required" },
        { status: 400 }
      );
    }

    const { data, meta } = await bookTicket({
      userId: sessionUser.user_id,
      eventId: body.eventId,
      ticketId: body.ticketId,
      idempotencyKey: body.idempotencyKey,
    });

    return NextResponse.json({ ok: true, booking: data, meta });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Booking transaction failed";
    return NextResponse.json({ ok: false, error: message }, { status: 409 });
  }
}
