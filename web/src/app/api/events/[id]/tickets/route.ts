import { NextResponse } from "next/server";
import { listEventTickets } from "@/lib/cockroach";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const { data, meta } = await listEventTickets(id);
    return NextResponse.json({ ok: true, tickets: data, meta });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load tickets";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
