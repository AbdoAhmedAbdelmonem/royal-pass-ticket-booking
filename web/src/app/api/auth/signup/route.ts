import { NextResponse } from "next/server";
import { attachSessionCookie, hashPassword } from "@/lib/auth";
import { runWithRetry, type UserItem } from "@/lib/cockroach";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as {
      name?: string;
      email?: string;
      password?: string;
    };

    const name = (body.name ?? "").trim();
    const email = (body.email ?? "").trim().toLowerCase();
    const password = body.password ?? "";

    if (name.length < 2) {
      return NextResponse.json(
        { ok: false, error: "Full name must be at least 2 characters." },
        { status: 400 }
      );
    }
    if (!email.includes("@") || !email.includes(".")) {
      return NextResponse.json(
        { ok: false, error: "Please enter a valid email address." },
        { status: 400 }
      );
    }
    if (password.length < 6) {
      return NextResponse.json(
        { ok: false, error: "Password must be at least 6 characters." },
        { status: 400 }
      );
    }

    const passwordHash = hashPassword(password);

    const { data, meta } = await runWithRetry(async (client) => {
      const existing = await client.query<{ user_id: string; password_hash: string | null }>(
        "SELECT user_id::text, password_hash FROM users WHERE email = $1",
        [email]
      );
      if (existing.rows.length > 0 && existing.rows[0].password_hash) {
        throw new Error("EMAIL_EXISTS");
      }

      if (existing.rows.length > 0) {
        const upd = await client.query<UserItem>(
          `
          UPDATE users
          SET name = $1, password_hash = $2
          WHERE email = $3
          RETURNING user_id::text, name, email, created_at::text
          `,
          [name, passwordHash, email]
        );
        return upd.rows[0];
      }

      const ins = await client.query<UserItem>(
        `
        INSERT INTO users (name, email, password_hash)
        VALUES ($1, $2, $3)
        RETURNING user_id::text, name, email, created_at::text
        `,
        [name, email, passwordHash]
      );
      return ins.rows[0];
    });

    const response = NextResponse.json({ ok: true, user: data, meta }, { status: 201 });
    attachSessionCookie(response, data);
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : "Sign up failed";
    if (message === "EMAIL_EXISTS") {
      return NextResponse.json(
        { ok: false, error: "An account with this email already exists. Please sign in." },
        { status: 409 }
      );
    }
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
