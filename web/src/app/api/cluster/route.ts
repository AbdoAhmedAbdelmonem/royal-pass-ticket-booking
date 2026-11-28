import { NextResponse } from "next/server";
import { getClusterTelemetry } from "@/lib/cockroach";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { data, meta } = await getClusterTelemetry();
    return NextResponse.json({ ok: true, ...data, meta });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Cluster telemetry unreachable";
    return NextResponse.json({ ok: false, error: message }, { status: 503 });
  }
}
