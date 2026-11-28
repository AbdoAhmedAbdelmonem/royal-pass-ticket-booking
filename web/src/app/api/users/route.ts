import { NextResponse } from "next/server";
import { listUsers, upsertUser } from "@/lib/cockroach";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { data, meta } = await listUsers();
    return NextResponse.json({ ok: true, users: data, meta });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to fetch users";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as { name?: string; email?: string };
    const { data, meta } = await upsertUser(body.name ?? "", body.email ?? "");
    return NextResponse.json({ ok: true, user: data, meta });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to create user";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
