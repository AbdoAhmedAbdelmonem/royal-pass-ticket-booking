import { NextResponse } from "next/server";
import { attachSessionCookie, verifyPassword } from "@/lib/auth";
import { runWithRetry, type UserItem } from "@/lib/cockroach";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      email?: string;
      password?: string;
    };

    const email = (body.email ?? "").trim().toLowerCase();
    const password = body.password ?? "";

    if (!email || !password) {
      return NextResponse.json(
        { ok: false, error: "Email and password are required." },
        { status: 400 }
      );
    }

    const { data, meta } = await runWithRetry(async (client) => {
      const res = await client.query<UserItem & { password_hash: string | null }>(
        "SELECT user_id::text, name, email, password_hash, created_at::text FROM users WHERE email = $1",
        [email]
      );
      const user = res.rows[0];
      if (!user || !verifyPassword(password, user.password_hash)) {
        return null;
      }
      return {
        user_id: user.user_id,
        name: user.name,
        email: user.email,
        created_at: user.created_at,
      } satisfies UserItem;
    });

    if (!data) {
      return NextResponse.json(
        { ok: false, error: "Invalid email or password." },
        { status: 401 }
      );
    }

    const response = NextResponse.json({ ok: true, user: data, meta });
    attachSessionCookie(response, data);
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Login failed";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}
