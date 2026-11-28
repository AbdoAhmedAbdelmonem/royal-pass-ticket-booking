"use client";

import { motion } from "framer-motion";
import {
  CheckCircle2,
  Copy,
  RefreshCw,
  Server,
  ShieldCheck,
  Ticket,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AppShell, type SnackbarMessage } from "@/components/AppShell";
import { AuthCard } from "@/components/AuthCard";
import type { BookingRecord, UserItem } from "@/lib/cockroach";
import { M3_TRANSITION, listContainerVariants, listItemVariants } from "@/lib/motion";

export function BookingsLedger() {
  const [bookings, setBookings] = useState<BookingRecord[]>([]);
  const [currentUser, setCurrentUser] = useState<UserItem | null>(null);
  const [authenticated, setAuthenticated] = useState(true);
  const [loading, setLoading] = useState(true);
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [replayHits, setReplayHits] = useState<Record<string, number>>({});
  const [snackbar, setSnackbar] = useState<SnackbarMessage | null>(null);
  const [clusterSummary, setClusterSummary] = useState({
    liveNodes: 3,
    totalNodes: 3,
    lbHealthy: true,
  });

  const loadBookings = useCallback(async () => {
    setLoading(true);
    try {
      const [bRes, meRes, cRes] = await Promise.all([
        fetch("/api/bookings", { cache: "no-store" }),
        fetch("/api/auth/me", { cache: "no-store" }),
        fetch("/api/cluster", { cache: "no-store" }),
      ]);
      const bData = await bRes.json();
      const meData = await meRes.json();
      const cData = await cRes.json();
      if (meData.ok) setCurrentUser(meData.user ?? null);
      if (bData.ok) {
        setAuthenticated(Boolean(bData.authenticated));
        setBookings(bData.bookings ?? []);
      }
      if (cData.ok) {
        const liveNodes = (cData.nodes || []).filter((n: { is_live: boolean }) => n.is_live).length;
        setClusterSummary({
          liveNodes,
          totalNodes: (cData.nodes || []).length || 3,
          lbHealthy: Boolean(cData.loadBalancer?.ok ?? true),
        });
      }
    } catch (err) {
      setSnackbar({
        id: String(Date.now()),
        text: err instanceof Error ? err.message : "Failed to load bookings",
        tone: "error",
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBookings();
  }, [loadBookings]);

  const handleReplay = async (b: BookingRecord) => {
    setReplayingId(b.booking_id);
    try {
      const res = await fetch("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: b.event_id,
          ticketId: b.ticket_id,
          idempotencyKey: b.idempotency_key,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Replay failed");
      setReplayHits((prev) => ({
        ...prev,
        [b.booking_id]: (prev[b.booking_id] ?? 0) + 1,
      }));
      setSnackbar({
        id: String(Date.now()),
        text: `Idempotent replay succeeded on Node #${data.meta?.servingNode ?? "?"} (${data.meta?.durationMs ?? 0}ms) — returned existing booking ${data.booking.booking_id.slice(0, 8)}… without double-booking.`,
        tone: "success",
      });
    } catch (err) {
      setSnackbar({
        id: String(Date.now()),
        text: err instanceof Error ? err.message : "Replay failed",
        tone: "error",
      });
    } finally {
      setReplayingId(null);
    }
  };

  return (
    <AppShell
      clusterSummary={clusterSummary}
      currentUser={currentUser}
      onUserChange={(u) => {
        setCurrentUser(u);
        setAuthenticated(Boolean(u));
        if (!u) setBookings([]);
      }}
      snackbar={snackbar}
      onDismissSnackbar={() => setSnackbar(null)}
    >
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={M3_TRANSITION.emphasized}
        className="flex flex-wrap items-end justify-between gap-4 pb-6 mb-6 border-b border-[var(--md-sys-color-outline-variant)]"
      >
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            Confirmed Passes &amp; Idempotency Ledger
          </h1>
          <p className="text-sm text-[var(--md-sys-color-on-surface-variant)] mt-1">
            Every record includes its CockroachDB gateway node, serialization retries, and unique{" "}
            <span className="font-mono-code text-xs">idempotency_key</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={loadBookings}
          className="m3-state-layer min-h-[48px] px-4 rounded-full border border-[var(--md-sys-color-outline)] bg-[var(--md-sys-color-surface-container)] text-sm font-semibold inline-flex items-center gap-2 cursor-pointer"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
          <span>Refresh Ledger</span>
        </button>
      </motion.div>

      <div className="rounded-3xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] overflow-hidden">
        {loading ? (
          <div className="p-8 text-sm text-[var(--md-sys-color-on-surface-variant)]">
            Loading distributed booking ledger...
          </div>
        ) : !authenticated ? (
          <div className="p-6 sm:p-10">
            <AuthCard
              onSuccess={() => {
                loadBookings();
              }}
            />
          </div>
        ) : bookings.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Ticket className="w-8 h-8 mx-auto text-[var(--md-sys-color-on-surface-variant)]" />
            <div className="font-semibold">No bookings yet</div>
            <p className="text-sm text-[var(--md-sys-color-on-surface-variant)]">
              Head to Discover to reserve a seat or run a contention wave in Cluster Lab.
            </p>
          </div>
        ) : (
          <motion.ul
            variants={listContainerVariants}
            initial="hidden"
            animate="visible"
            className="divide-y divide-[var(--md-sys-color-outline-variant)]"
          >
            {bookings.map((b) => {
              const replays = replayHits[b.booking_id] ?? 0;
              return (
                <motion.li
                  key={b.booking_id}
                  variants={listItemVariants}
                  className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-[var(--md-sys-color-surface-container)] transition-colors"
                >
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold"
                        style={{
                          backgroundColor: "var(--md-sys-color-success-container)",
                          color: "var(--md-sys-color-on-success-container)",
                        }}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        {b.booking_status.toUpperCase()}
                      </span>
                      <span className="font-mono-code text-xs font-bold px-2.5 py-0.5 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]">
                        Seat {b.seat_label} ({b.tier})
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-mono-code text-[var(--md-sys-color-on-surface-variant)]">
                        <Server className="w-3.5 h-3.5" aria-hidden="true" />
                        Node #{b.serving_node ?? "?"} • {b.retries} retries
                      </span>
                      {replays > 0 && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[var(--md-sys-color-secondary-container)] text-[var(--md-sys-color-on-secondary-container)]">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Replayed {replays}x safely
                        </span>
                      )}
                    </div>

                    <div className="font-bold text-base">
                      {b.event_title}{" "}
                      <span className="font-normal text-sm text-[var(--md-sys-color-on-surface-variant)]">
                        — {b.user_name || b.user_email}
                      </span>
                    </div>

                    <div className="text-xs font-mono-code text-[var(--md-sys-color-on-surface-variant)] truncate">
                      key: {b.idempotency_key} • EGP {b.price.toFixed(2)} •{" "}
                      {new Date(b.booking_time).toLocaleString()}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={replayingId === b.booking_id}
                    onClick={() => handleReplay(b)}
                    className="m3-state-layer shrink-0 min-h-[48px] px-4 rounded-full border border-[var(--md-sys-color-outline)] bg-[var(--md-sys-color-surface-container-high)] text-xs font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {replayingId === b.booking_id ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                    <span>Test Idempotent Replay</span>
                  </button>
                </motion.li>
              );
            })}
          </motion.ul>
        )}
      </div>
    </AppShell>
  );
}
