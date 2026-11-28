"use client";

import { motion } from "framer-motion";
import {
  Activity,
  CheckCircle2,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell, type SnackbarMessage } from "@/components/AppShell";
import {
  TopologyMotionGraphic,
  type NodeTelemetry,
} from "@/components/TopologyMotionGraphic";
import type { EventSummary } from "@/lib/cockroach";
import { M3_TRANSITION } from "@/lib/motion";

interface ClusterPayload {
  ok: boolean;
  nodes: Array<{
    node_id: number;
    address: string;
    sql_address: string;
    build_tag: string;
    is_live: boolean;
    started_at: string;
  }>;
  ranges: Array<{
    table_name: string;
    range_id: number;
    lease_holder: number;
    replicas: number[];
    voting_replicas: number[];
    range_size_mb: number;
  }>;
  loadBalancer: {
    ok: boolean;
    listen_addr: string;
    total_routed: number;
    total_failovers: number;
    healthy_nodes: number;
    backends: Array<{
      node_id: number;
      sql_addr: string;
      healthy: boolean;
      total_connections: number;
      failed_connections: number;
      bytes_sent: number;
      bytes_recv: number;
    }>;
    recent_routes: Array<{ timestamp: number; node_id: number; sql_addr: string }>;
  } | null;
}

interface StressWaveResult {
  ok: boolean;
  mode: "contention" | "idempotency";
  eventTitle: string;
  beforeAvailable: number;
  afterAvailable: number;
  totalDurationMs: number;
  summary: {
    succeededNew: number;
    idempotentReplays: number;
    rejectedSoldOutOrError: number;
    totalSerializationRetries: number;
    totalFailovers: number;
  };
  results: Array<{
    worker: number;
    ok: boolean;
    bookingId?: string;
    seatLabel?: string;
    idempotentReplay?: boolean;
    servingNode: number | null;
    retries: number;
    failovers: number;
    durationMs: number;
    error?: string;
  }>;
}

export function ClusterLab() {
  const [cluster, setCluster] = useState<ClusterPayload | null>(null);
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [autoPoll, setAutoPoll] = useState(true);
  const [loading, setLoading] = useState(true);

  const [stressEventId, setStressEventId] = useState<string>("");
  const [concurrency, setConcurrency] = useState<number>(8);
  const [mode, setMode] = useState<"contention" | "idempotency">("contention");
  const [runningStress, setRunningStress] = useState(false);
  const [stressReport, setStressReport] = useState<StressWaveResult | null>(null);
  const [snackbar, setSnackbar] = useState<SnackbarMessage | null>(null);

  const fetchTelemetry = useCallback(async () => {
    try {
      const [cRes, eRes] = await Promise.all([
        fetch("/api/cluster", { cache: "no-store" }),
        fetch("/api/events", { cache: "no-store" }),
      ]);
      const cData = (await cRes.json()) as ClusterPayload;
      const eData = await eRes.json();
      if (cData.ok) setCluster(cData);
      if (eData.ok) {
        setEvents(eData.events);
        setStressEventId((prev) => prev || eData.events[0]?.event_id || "");
      }
    } catch {
      // Keep last known telemetry
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTelemetry();
  }, [fetchTelemetry]);

  useEffect(() => {
    if (!autoPoll) return;
    let active = true;
    let inflight = false;
    const id = setInterval(async () => {
      if (!active || inflight) return;
      inflight = true;
      try {
        await fetchTelemetry();
      } finally {
        inflight = false;
      }
    }, 2500);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [autoPoll, fetchTelemetry]);

  const topologyNodes: NodeTelemetry[] = useMemo(() => {
    const lbBackends = new Map(
      (cluster?.loadBalancer?.backends ?? []).map((b) => [b.node_id, b])
    );
    return (cluster?.nodes ?? []).map((n) => {
      const b = lbBackends.get(n.node_id);
      return {
        node_id: n.node_id,
        sql_address: n.sql_address,
        build_tag: n.build_tag,
        is_live: n.is_live,
        lbHealthy: b?.healthy ?? true,
        totalConnections: b?.total_connections ?? 0,
      };
    });
  }, [cluster]);

  const lastRoutedNode =
    cluster?.loadBalancer?.recent_routes?.[0]?.node_id ?? null;

  const liveCount = topologyNodes.filter((n) => n.is_live).length;

  const handleRunStressWave = async () => {
    setRunningStress(true);
    try {
      const res = await fetch("/api/stress-test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: stressEventId || undefined,
          concurrency,
          mode,
        }),
      });
      const data = (await res.json()) as StressWaveResult;
      if (!res.ok || !data.ok) {
        throw new Error((data as unknown as { error?: string }).error || "Stress wave failed");
      }
      setStressReport(data);
      setSnackbar({
        id: String(Date.now()),
        text: `Stress wave finished in ${data.totalDurationMs}ms: ${data.summary.succeededNew} booked, ${data.summary.idempotentReplays} replays, ${data.summary.totalSerializationRetries} serialization retries.`,
        tone: "success",
      });
      await fetchTelemetry();
    } catch (err) {
      setSnackbar({
        id: String(Date.now()),
        text: err instanceof Error ? err.message : "Stress test error",
        tone: "error",
      });
    } finally {
      setRunningStress(false);
    }
  };

  return (
    <AppShell
      clusterSummary={{
        liveNodes: liveCount || 3,
        totalNodes: topologyNodes.length || 3,
        lbHealthy: Boolean(cluster?.loadBalancer?.ok ?? true),
      }}
      snackbar={snackbar}
      onDismissSnackbar={() => setSnackbar(null)}
    >
      <div className="flex flex-wrap items-end justify-between gap-4 pb-6 mb-6 border-b border-[var(--md-sys-color-outline-variant)]">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            Distributed Cluster &amp; Stress Lab
          </h1>
          <p className="text-sm text-[var(--md-sys-color-on-surface-variant)] mt-1">
            Inspect round-robin load balancing (:26250), Raft replication across 3 nodes, and live SERIALIZABLE contention.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            aria-pressed={autoPoll}
            onClick={() => setAutoPoll((v) => !v)}
            className="m3-state-layer min-h-[48px] px-4 rounded-full border border-[var(--md-sys-color-outline)] text-xs font-semibold inline-flex items-center gap-2 cursor-pointer"
            style={{
              backgroundColor: autoPoll
                ? "var(--md-sys-color-secondary-container)"
                : "var(--md-sys-color-surface-container)",
              color: autoPoll
                ? "var(--md-sys-color-on-secondary-container)"
                : "var(--md-sys-color-on-surface)",
            }}
          >
            <Activity className="w-4 h-4" />
            <span>{autoPoll ? "Live Polling (2.5s)" : "Polling Paused"}</span>
          </button>
          <button
            type="button"
            onClick={fetchTelemetry}
            aria-label="Refresh telemetry"
            className="m3-state-layer min-h-[48px] min-w-[48px] rounded-full grid place-items-center border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)] cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      <div className="space-y-6">
        {/* Signature Motion Graphics Topology */}
        <TopologyMotionGraphic
          nodes={topologyNodes}
          lbActive={Boolean(cluster?.loadBalancer?.ok)}
          lastActiveNode={lastRoutedNode}
        />

        {/* Load Balancer Stats + Live Stress Simulator */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Interactive Contention & Idempotency Simulator */}
          <div className="lg:col-span-7 rounded-3xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-5 space-y-4">
            <div>
              <h2 className="text-base font-bold flex items-center gap-2">
                <Zap className="w-4 h-4 text-[var(--md-sys-color-tertiary)]" />
                Live Concurrency &amp; Contention Simulator
              </h2>
              <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
                Launch parallel transactions through the Load Balancer to test CockroachDB 40001 retries and idempotency.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="flex flex-col gap-1 text-xs font-semibold">
                Target Event
                <select
                  value={stressEventId}
                  onChange={(e) => setStressEventId(e.target.value)}
                  className="min-h-[46px] px-3 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-xs font-normal"
                >
                  {events.map((e) => (
                    <option key={e.event_id} value={e.event_id}>
                      {e.title} ({e.available_tickets}/{e.total_tickets})
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs font-semibold">
                Test Mode
                <select
                  value={mode}
                  onChange={(e) =>
                    setMode(e.target.value as "contention" | "idempotency")
                  }
                  className="min-h-[46px] px-3 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-xs font-normal"
                >
                  <option value="contention">Parallel Contention (Unique Keys)</option>
                  <option value="idempotency">Idempotency Storm (Shared Key)</option>
                </select>
              </label>

              <label className="flex flex-col gap-1 text-xs font-semibold">
                Parallel Workers: {concurrency}
                <input
                  type="range"
                  min={2}
                  max={20}
                  value={concurrency}
                  onChange={(e) => setConcurrency(Number(e.target.value))}
                  className="mt-3 accent-[var(--md-sys-color-primary)]"
                />
              </label>
            </div>

            <button
              type="button"
              disabled={runningStress}
              onClick={handleRunStressWave}
              className="m3-state-layer min-h-[48px] px-6 rounded-full bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)] font-semibold text-sm inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {runningStress ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <Play className="w-4 h-4" />
              )}
              <span>
                {runningStress
                  ? "Executing Parallel Transactions..."
                  : `Launch ${concurrency} Concurrent Transactions`}
              </span>
            </button>

            {stressReport && (
              <motion.div
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={M3_TRANSITION.emphasized}
                className="space-y-3 pt-2 border-t border-[var(--md-sys-color-outline-variant)]"
              >
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="rounded-2xl bg-[var(--md-sys-color-surface-container)] p-2.5">
                    <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                      Inventory
                    </div>
                    <div className="font-mono-code font-bold text-sm">
                      {stressReport.beforeAvailable} → {stressReport.afterAvailable}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[var(--md-sys-color-surface-container)] p-2.5">
                    <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                      New / Replays
                    </div>
                    <div className="font-mono-code font-bold text-sm">
                      {stressReport.summary.succeededNew} /{" "}
                      {stressReport.summary.idempotentReplays}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[var(--md-sys-color-surface-container)] p-2.5">
                    <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                      40001 Retries
                    </div>
                    <div className="font-mono-code font-bold text-sm">
                      {stressReport.summary.totalSerializationRetries}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[var(--md-sys-color-surface-container)] p-2.5">
                    <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                      Total Wall Time
                    </div>
                    <div className="font-mono-code font-bold text-sm">
                      {stressReport.totalDurationMs} ms
                    </div>
                  </div>
                </div>

                {/* Animated Transaction Waterfall */}
                <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                  {stressReport.results.map((r) => {
                    const maxMs = Math.max(
                      100,
                      ...stressReport.results.map((x) => x.durationMs || 0)
                    );
                    const widthPct = Math.max(
                      8,
                      Math.round(((r.durationMs || 15) / maxMs) * 100)
                    );
                    return (
                      <div
                        key={r.worker}
                        className="flex items-center gap-2 text-xs font-mono-code"
                      >
                        <span className="w-10 text-[var(--md-sys-color-on-surface-variant)]">
                          W{r.worker}
                        </span>
                        <div className="flex-1 h-6 rounded-lg bg-[var(--md-sys-color-surface)] overflow-hidden flex items-center px-2 relative">
                          <motion.div
                            initial={{ width: 0 }}
                            animate={{ width: `${widthPct}%` }}
                            transition={M3_TRANSITION.emphasized}
                            className="absolute inset-y-0 left-0 rounded-lg opacity-30"
                            style={{
                              backgroundColor: r.ok
                                ? r.idempotentReplay
                                  ? "var(--md-sys-color-secondary)"
                                  : "var(--md-sys-color-primary)"
                                : "var(--md-sys-color-error)",
                            }}
                          />
                          <span className="relative z-10 truncate">
                            {r.ok
                              ? `Node #${r.servingNode ?? "?"} • Seat ${r.seatLabel} ${
                                  r.idempotentReplay ? "(REPLAY)" : ""
                                } • ${r.retries} retry • ${r.durationMs}ms`
                              : `Rejected: ${r.error}`}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </motion.div>
            )}
          </div>

          {/* Load Balancer Distribution Panel */}
          <div className="lg:col-span-5 rounded-3xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-bold flex items-center gap-2 min-w-0">
                <Server className="w-4 h-4 text-[var(--md-sys-color-primary)] shrink-0" />
                Load Balancer (:26250)
              </h2>
              <span className="shrink-0 whitespace-nowrap inline-flex items-center font-mono-code text-xs px-2.5 py-1 rounded-full bg-[var(--md-sys-color-surface-container-high)]">
                {cluster?.loadBalancer?.total_routed ?? 0} routed
              </span>
            </div>

            {cluster?.loadBalancer ? (
              <div className="space-y-3">
                {cluster.loadBalancer.backends.map((b) => {
                  const maxConn = Math.max(
                    1,
                    ...cluster.loadBalancer!.backends.map((x) => x.total_connections)
                  );
                  const pct = Math.round((b.total_connections / maxConn) * 100);
                  return (
                    <div
                      key={b.node_id}
                      className="rounded-2xl p-3 bg-[var(--md-sys-color-surface-container)] space-y-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold flex items-center gap-1.5">
                          {b.healthy ? (
                            <CheckCircle2
                              className="w-3.5 h-3.5"
                              style={{ color: "var(--md-sys-color-success)" }}
                            />
                          ) : (
                            <ShieldAlert
                              className="w-3.5 h-3.5"
                              style={{ color: "var(--md-sys-color-error)" }}
                            />
                          )}
                          Node #{b.node_id} ({b.sql_addr})
                        </span>
                        <span className="font-mono-code font-semibold">
                          {b.total_connections} conns
                        </span>
                      </div>
                      <div className="h-2 rounded-full bg-black/15 overflow-hidden">
                        <motion.div
                          className="h-full rounded-full bg-[var(--md-sys-color-primary)]"
                          animate={{ width: `${pct}%` }}
                          transition={M3_TRANSITION.emphasized}
                        />
                      </div>
                    </div>
                  );
                })}
                <div className="text-xs text-[var(--md-sys-color-on-surface-variant)] font-mono-code pt-1">
                  Failovers detected: {cluster.loadBalancer.total_failovers} • Stats:{" "}
                  <a
                    href="http://127.0.0.1:8088/stats"
                    target="_blank"
                    rel="noreferrer"
                    className="underline text-[var(--md-sys-color-primary)]"
                  >
                    :8088/stats
                  </a>
                </div>
              </div>
            ) : (
              <div className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
                Load balancer stats endpoint (:8088) unreachable — app is using direct multi-node failover.
              </div>
            )}
          </div>
        </div>

        {/* Raft Range Distribution Table */}
        <div className="rounded-3xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-5">
          <h2 className="text-base font-bold mb-3">
            Raft Range Placements (`SHOW RANGES FROM DATABASE ticket_booking`)
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-[var(--md-sys-color-outline-variant)] text-[var(--md-sys-color-on-surface-variant)]">
                  <th className="py-2.5 pr-4 font-semibold">Table</th>
                  <th className="py-2.5 pr-4 font-semibold">Range ID</th>
                  <th className="py-2.5 pr-4 font-semibold">Lease Holder</th>
                  <th className="py-2.5 pr-4 font-semibold">Replicas</th>
                  <th className="py-2.5 font-semibold">Voting Replicas</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--md-sys-color-outline-variant)] font-mono-code">
                {(cluster?.ranges ?? []).map((r) => (
                  <tr key={r.range_id}>
                    <td className="py-2.5 pr-4 font-bold">{r.table_name}</td>
                    <td className="py-2.5 pr-4">#{r.range_id}</td>
                    <td className="py-2.5 pr-4">Node #{r.lease_holder}</td>
                    <td className="py-2.5 pr-4">{`{${(r.replicas || []).join(", ")}}`}</td>
                    <td className="py-2.5">{`{${(r.voting_replicas || []).join(", ")}}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
