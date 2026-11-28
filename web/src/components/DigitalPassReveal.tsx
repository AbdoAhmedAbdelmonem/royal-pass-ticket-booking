"use client";

import { motion } from "framer-motion";
import { CheckCircle2, Copy, RefreshCw, Server, ShieldCheck } from "lucide-react";
import type { BookingRecord, TxMeta } from "@/lib/cockroach";
import { M3_TRANSITION } from "@/lib/motion";

interface DigitalPassRevealProps {
  booking: BookingRecord;
  meta: TxMeta | null;
  replaying: boolean;
  onReplayIdempotency: () => void;
  onReset: () => void;
}

export function DigitalPassReveal({
  booking,
  meta,
  replaying,
  onReplayIdempotency,
  onReset,
}: DigitalPassRevealProps) {
  const isReplay = Boolean(booking.idempotent_replay);

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 18, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={M3_TRANSITION.expressive}
      className="rounded-3xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)] overflow-hidden"
    >
      {/* Top Pass Header */}
      <div
        className="p-5 flex items-start justify-between gap-3"
        style={{
          backgroundColor: isReplay
            ? "var(--md-sys-color-secondary-container)"
            : "var(--md-sys-color-primary-container)",
          color: isReplay
            ? "var(--md-sys-color-on-secondary-container)"
            : "var(--md-sys-color-on-primary-container)",
        }}
      >
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider mb-1">
            {isReplay ? (
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
            )}
            <span>
              {isReplay ? "Idempotent Replay Verified" : "Confirmed Distributed Pass"}
            </span>
          </div>
          <h3 className="text-lg font-bold leading-snug">{booking.event_title}</h3>
          <p className="text-xs opacity-80 mt-0.5">{booking.venue || "Main Venue"}</p>
        </div>
        <div className="text-right shrink-0">
          <div className="text-[11px] uppercase opacity-75">Seat</div>
          <div className="text-xl font-extrabold font-mono-code">{booking.seat_label}</div>
          <div className="text-xs font-semibold">{booking.tier}</div>
        </div>
      </div>

      {/* Animated Perforation & Distributed Telemetry */}
      <div className="p-5 space-y-4">
        <div className="grid grid-cols-3 gap-2.5 text-center">
          <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] p-2.5 border border-[var(--md-sys-color-outline-variant)]">
            <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">Node</div>
            <div className="font-mono-code font-bold text-sm flex items-center justify-center gap-1 mt-0.5">
              <Server className="w-3.5 h-3.5 text-[var(--md-sys-color-primary)]" aria-hidden="true" />
              #{meta?.servingNode ?? booking.serving_node ?? "?"}
            </div>
          </div>
          <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] p-2.5 border border-[var(--md-sys-color-outline-variant)]">
            <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">40001 Retries</div>
            <div className="font-mono-code font-bold text-sm mt-0.5">
              {meta?.retries ?? booking.retries}
            </div>
          </div>
          <div className="rounded-2xl bg-[var(--md-sys-color-surface-container-low)] p-2.5 border border-[var(--md-sys-color-outline-variant)]">
            <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">Latency</div>
            <div className="font-mono-code font-bold text-sm mt-0.5">
              {meta ? `${meta.durationMs}ms` : "OK"}
            </div>
          </div>
        </div>

        <div className="ticket-perforation pt-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--md-sys-color-on-surface-variant)]">Booking ID</span>
            <span className="font-mono-code font-medium truncate max-w-[200px]">
              {booking.booking_id}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--md-sys-color-on-surface-variant)]">Idempotency Key</span>
            <span className="font-mono-code font-medium truncate max-w-[200px]">
              {booking.idempotency_key}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-[var(--md-sys-color-on-surface-variant)]">Price Paid</span>
            <span className="font-bold">EGP {booking.price.toFixed(2)}</span>
          </div>
        </div>

        {/* Interactive Idempotency Proof Button */}
        <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
          <button
            type="button"
            disabled={replaying}
            onClick={onReplayIdempotency}
            className="m3-state-layer flex-1 min-h-[48px] px-4 rounded-full font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer border border-[var(--md-sys-color-outline)] bg-[var(--md-sys-color-surface-container-high)] text-[var(--md-sys-color-on-surface)]"
          >
            {replaying ? (
              <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Copy className="w-4 h-4" aria-hidden="true" />
            )}
            <span>Replay Same Key (Test Idempotency)</span>
          </button>

          <button
            type="button"
            onClick={onReset}
            className="m3-state-layer min-h-[48px] px-5 rounded-full font-semibold text-sm cursor-pointer bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
          >
            Book Another
          </button>
        </div>
      </div>
    </motion.div>
  );
}
