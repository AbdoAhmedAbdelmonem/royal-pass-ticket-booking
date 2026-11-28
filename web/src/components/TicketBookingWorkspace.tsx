"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  Calendar,
  Check,
  KeyRound,
  Lock,
  LogOut,
  MapPin,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Ticket,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell, type SnackbarMessage } from "@/components/AppShell";
import { AuthCard } from "@/components/AuthCard";
import { DigitalPassReveal } from "@/components/DigitalPassReveal";
import type {
  BookingRecord,
  EventSummary,
  TicketItem,
  TxMeta,
  UserItem,
} from "@/lib/cockroach";
import { M3_TRANSITION, listContainerVariants, listItemVariants } from "@/lib/motion";

function makeUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `key-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function TicketBookingWorkspace() {
  const [events, setEvents] = useState<EventSummary[]>([]);
  const [currentUser, setCurrentUser] = useState<UserItem | null>(null);
  const [authLoaded, setAuthLoaded] = useState(false);
  const [tickets, setTickets] = useState<TicketItem[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => makeUuid());

  const [loadingEvents, setLoadingEvents] = useState(true);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [replaying, setReplaying] = useState(false);

  const [confirmedBooking, setConfirmedBooking] = useState<BookingRecord | null>(null);
  const [confirmedMeta, setConfirmedMeta] = useState<TxMeta | null>(null);
  const [lastNode, setLastNode] = useState<number | null>(null);
  const [clusterSummary, setClusterSummary] = useState({
    liveNodes: 3,
    totalNodes: 3,
    lbHealthy: true,
  });

  // Inline create-event dialog state
  const [showNewEvent, setShowNewEvent] = useState(false);
  const [newEventTitle, setNewEventTitle] = useState("");
  const [newEventCategory, setNewEventCategory] = useState("Tech Summit");
  const [newEventVenue, setNewEventVenue] = useState("Alexandria Great Hall");
  const [newEventTickets, setNewEventTickets] = useState(12);
  const [newEventPrice, setNewEventPrice] = useState(320);

  const [snackbar, setSnackbar] = useState<SnackbarMessage | null>(null);

  const notify = useCallback((text: string, tone: SnackbarMessage["tone"] = "info") => {
    setSnackbar({ id: makeUuid(), text, tone });
  }, []);

  useEffect(() => {
    if (!snackbar) return;
    const t = setTimeout(() => setSnackbar(null), 5000);
    return () => clearTimeout(t);
  }, [snackbar]);

  const loadBootstrap = useCallback(async () => {
    setLoadingEvents(true);
    try {
      const [evRes, meRes, clsRes] = await Promise.all([
        fetch("/api/events", { cache: "no-store" }),
        fetch("/api/auth/me", { cache: "no-store" }),
        fetch("/api/cluster", { cache: "no-store" }),
      ]);
      const evData = await evRes.json();
      const meData = await meRes.json();
      const clsData = await clsRes.json();

      if (evData.ok) {
        setEvents(evData.events);
        if (evData.meta?.servingNode) setLastNode(evData.meta.servingNode);
        setSelectedEventId((prev) => prev ?? evData.events[0]?.event_id ?? null);
      }
      if (meData.ok) {
        setCurrentUser(meData.user ?? null);
      }
      setAuthLoaded(true);
      if (clsData.ok) {
        const liveNodes = (clsData.nodes || []).filter((n: { is_live: boolean }) => n.is_live).length;
        setClusterSummary({
          liveNodes,
          totalNodes: (clsData.nodes || []).length || 3,
          lbHealthy: Boolean(clsData.loadBalancer?.ok ?? true),
        });
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to load cluster data", "error");
      setAuthLoaded(true);
    } finally {
      setLoadingEvents(false);
    }
  }, [notify]);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  const loadTicketsForEvent = useCallback(async (eventId: string) => {
    setLoadingTickets(true);
    try {
      const res = await fetch(`/api/events/${eventId}/tickets`, { cache: "no-store" });
      const data = await res.json();
      if (data.ok) {
        setTickets(data.tickets);
        const firstAvailable = (data.tickets as TicketItem[]).find((t) => t.status === "available");
        setSelectedTicketId(firstAvailable?.ticket_id ?? null);
        if (data.meta?.servingNode) setLastNode(data.meta.servingNode);
      }
    } catch {
      setTickets([]);
    } finally {
      setLoadingTickets(false);
    }
  }, []);

  useEffect(() => {
    if (selectedEventId) {
      setConfirmedBooking(null);
      setIdempotencyKey(makeUuid());
      loadTicketsForEvent(selectedEventId);
    }
  }, [selectedEventId, loadTicketsForEvent]);

  const categories = useMemo(() => {
    const set = new Set<string>(["All"]);
    for (const ev of events) set.add(ev.category);
    return Array.from(set);
  }, [events]);

  const filteredEvents = useMemo(() => {
    if (selectedCategory === "All") return events;
    return events.filter((e) => e.category === selectedCategory);
  }, [events, selectedCategory]);

  const activeEvent = useMemo(
    () => events.find((e) => e.event_id === selectedEventId) ?? null,
    [events, selectedEventId]
  );

  const groupedTickets = useMemo(() => {
    const groups = new Map<string, TicketItem[]>();
    for (const t of tickets) {
      const list = groups.get(t.tier) ?? [];
      list.push(t);
      groups.set(t.tier, list);
    }
    return Array.from(groups.entries());
  }, [tickets]);

  const handleBookTicket = async () => {
    if (!selectedEventId) return;
    if (!currentUser) {
      notify("Please sign in or create an account before booking.", "error");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: selectedEventId,
          ticketId: selectedTicketId,
          idempotencyKey,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Booking transaction failed");
      }
      setConfirmedBooking(data.booking);
      setConfirmedMeta(data.meta);
      if (data.meta?.servingNode) setLastNode(data.meta.servingNode);
      notify(
        `Ticket ${data.booking.seat_label} booked via Node #${data.meta?.servingNode ?? "?"} (${data.meta?.retries ?? 0} retries, ${data.meta?.durationMs ?? 0}ms)`,
        "success"
      );
      await Promise.all([loadBootstrap(), loadTicketsForEvent(selectedEventId)]);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Booking failed", "error");
    } finally {
      setSubmitting(false);
    }
  };

  const handleReplayIdempotency = async () => {
    if (!confirmedBooking) return;
    setReplaying(true);
    try {
      const res = await fetch("/api/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: confirmedBooking.event_id,
          ticketId: confirmedBooking.ticket_id,
          idempotencyKey: confirmedBooking.idempotency_key,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Replay failed");
      }
      setConfirmedBooking(data.booking);
      setConfirmedMeta(data.meta);
      notify(
        `Idempotent replay verified on Node #${data.meta?.servingNode ?? "?"}: same pass returned, 0 extra tickets deducted.`,
        "success"
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : "Replay failed", "error");
    } finally {
      setReplaying(false);
    }
  };

  const handleLogoutInline = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setCurrentUser(null);
    notify("Signed out.", "info");
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEventTitle.trim()) return;
    try {
      const res = await fetch("/api/events", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newEventTitle,
          category: newEventCategory,
          venue: newEventVenue,
          ticketCount: newEventTickets,
          price: newEventPrice,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to create event");
      setShowNewEvent(false);
      setNewEventTitle("");
      await loadBootstrap();
      setSelectedEventId(data.event.event_id);
      notify(`Created "${data.event.title}" with ${data.event.total_tickets} distributed tickets`, "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : "Create event failed", "error");
    }
  };

  const selectedTicket = tickets.find((t) => t.ticket_id === selectedTicketId) ?? null;

  return (
    <AppShell
      clusterSummary={clusterSummary}
      currentUser={currentUser}
      onUserChange={(u) => setCurrentUser(u)}
      snackbar={snackbar}
      onDismissSnackbar={() => setSnackbar(null)}
    >
      {/* Editorial M3 Hero Header */}
      <motion.section
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={M3_TRANSITION.emphasized}
        className="mb-7 flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--md-sys-color-outline-variant)]"
      >
        <div className="max-w-2xl">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] mb-3">
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            <span>
              3-Node CockroachDB • Load Balancer :26250
              {lastNode ? ` • Last Gateway Node #${lastNode}` : ""}
            </span>
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight leading-tight">
            Reserve live seats with atomic distributed consistency
          </h1>
          <p className="text-sm sm:text-base text-[var(--md-sys-color-on-surface-variant)] mt-2">
            Every booking executes in a SERIALIZABLE CockroachDB transaction with automatic{" "}
            <span className="font-mono-code text-xs px-1.5 py-0.5 rounded bg-[var(--md-sys-color-surface-container-high)]">
              40001
            </span>{" "}
            conflict retries, UUID idempotency keys, and round-robin node failover.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowNewEvent((v) => !v)}
            className="m3-state-layer min-h-[48px] px-5 rounded-full font-semibold text-sm flex items-center gap-2 border border-[var(--md-sys-color-outline)] bg-[var(--md-sys-color-surface-container)] cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>New Event</span>
          </button>
          <button
            type="button"
            onClick={loadBootstrap}
            aria-label="Refresh events and inventory"
            className="m3-state-layer min-h-[48px] min-w-[48px] rounded-full grid place-items-center bg-[var(--md-sys-color-surface-container)] border border-[var(--md-sys-color-outline-variant)] cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loadingEvents ? "animate-spin" : ""}`} />
          </button>
        </div>
      </motion.section>

      {/* Optional Inline Event Creation Form */}
      <AnimatePresence>
        {showNewEvent && (
          <motion.form
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={M3_TRANSITION.emphasized}
            onSubmit={handleCreateEvent}
            className="overflow-hidden mb-6"
          >
            <div className="rounded-3xl p-5 border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
              <label className="lg:col-span-2 flex flex-col gap-1 text-xs font-semibold">
                Event Title
                <input
                  required
                  value={newEventTitle}
                  onChange={(e) => setNewEventTitle(e.target.value)}
                  placeholder="e.g., Cairo Distributed Systems Workshop"
                  className="min-h-[48px] px-3.5 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-sm font-normal"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold">
                Category
                <select
                  value={newEventCategory}
                  onChange={(e) => setNewEventCategory(e.target.value)}
                  className="min-h-[48px] px-3 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-sm font-normal"
                >
                  <option>Tech Summit</option>
                  <option>Conference</option>
                  <option>Music</option>
                  <option>Sports</option>
                </select>
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold">
                Venue
                <input
                  value={newEventVenue}
                  onChange={(e) => setNewEventVenue(e.target.value)}
                  className="min-h-[48px] px-3.5 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-sm font-normal"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-semibold">
                Tickets / Base Price
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={2}
                    max={50}
                    value={newEventTickets}
                    onChange={(e) => setNewEventTickets(Number(e.target.value))}
                    aria-label="Ticket count"
                    className="w-20 min-h-[48px] px-2.5 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-sm font-normal"
                  />
                  <input
                    type="number"
                    min={10}
                    value={newEventPrice}
                    onChange={(e) => setNewEventPrice(Number(e.target.value))}
                    aria-label="Base price"
                    className="w-24 min-h-[48px] px-2.5 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-sm font-normal"
                  />
                </div>
              </label>
              <button
                type="submit"
                className="m3-state-layer min-h-[48px] px-5 rounded-full font-semibold text-sm bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)] cursor-pointer"
              >
                Create Event
              </button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {/* M3 Filter Chips (strictly collection filtering) */}
      <div
        role="group"
        aria-label="Filter events by category"
        className="flex flex-wrap gap-2 mb-6"
      >
        {categories.map((cat) => {
          const selected = selectedCategory === cat;
          return (
            <button
              key={cat}
              type="button"
              aria-pressed={selected}
              onClick={() => setSelectedCategory(cat)}
              className="m3-state-layer min-h-[44px] px-4 rounded-xl text-sm font-semibold flex items-center gap-2 border cursor-pointer"
              style={{
                backgroundColor: selected
                  ? "var(--md-sys-color-secondary-container)"
                  : "var(--md-sys-color-surface-container-low)",
                color: selected
                  ? "var(--md-sys-color-on-secondary-container)"
                  : "var(--md-sys-color-on-surface-variant)",
                borderColor: selected
                  ? "transparent"
                  : "var(--md-sys-color-outline-variant)",
              }}
            >
              {selected && <Check className="w-4 h-4" aria-hidden="true" />}
              <span>{cat}</span>
            </button>
          );
        })}
      </div>

      {/* Adaptive M3 List-Detail Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left List Pane: Events */}
        <motion.div
          variants={listContainerVariants}
          initial="hidden"
          animate="visible"
          className="lg:col-span-7 space-y-3"
        >
          {loadingEvents ? (
            <div className="rounded-3xl p-8 border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-sm text-[var(--md-sys-color-on-surface-variant)]">
              Loading events across CockroachDB cluster...
            </div>
          ) : filteredEvents.length === 0 ? (
            <div className="rounded-3xl p-8 border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] text-sm text-[var(--md-sys-color-on-surface-variant)]">
              No events match this filter.
            </div>
          ) : (
            <AnimatePresence mode="popLayout">
              {filteredEvents.map((ev) => {
                const isSelected = ev.event_id === selectedEventId;
                const pct =
                  ev.total_tickets > 0
                    ? Math.round((ev.available_tickets / ev.total_tickets) * 100)
                    : 0;
                const soldOut = ev.available_tickets === 0;

                return (
                  <motion.button
                    key={ev.event_id}
                    layout
                    variants={listItemVariants}
                    exit={{ opacity: 0, scale: 0.97 }}
                    type="button"
                    onClick={() => setSelectedEventId(ev.event_id)}
                    className="m3-state-layer w-full text-left rounded-3xl p-5 border cursor-pointer transition-colors"
                    style={{
                      backgroundColor: isSelected
                        ? "var(--md-sys-color-primary-container)"
                        : "var(--md-sys-color-surface-container-low)",
                      color: isSelected
                        ? "var(--md-sys-color-on-primary-container)"
                        : "var(--md-sys-color-on-surface)",
                      borderColor: isSelected
                        ? "var(--md-sys-color-primary)"
                        : "var(--md-sys-color-outline-variant)",
                    }}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 text-xs font-semibold opacity-80 mb-1">
                          <span>{ev.category}</span>
                          <span>•</span>
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
                            {new Date(ev.event_date).toLocaleDateString("en-US", {
                              month: "short",
                              day: "numeric",
                              year: "numeric",
                            })}
                          </span>
                        </div>
                        <h2 className="text-lg font-bold tracking-tight">{ev.title}</h2>
                        <div className="flex items-center gap-1.5 text-xs opacity-80 mt-1">
                          <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>{ev.venue}</span>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-xs opacity-75">From</div>
                        <div className="text-lg font-extrabold font-mono-code">
                          EGP {ev.min_price.toFixed(0)}
                        </div>
                        <span
                          className="inline-flex items-center gap-1 mt-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap"
                          style={{
                            backgroundColor: soldOut
                              ? "var(--md-sys-color-error-container)"
                              : "var(--md-sys-color-surface-container-highest)",
                            color: soldOut
                              ? "var(--md-sys-color-on-error-container)"
                              : "var(--md-sys-color-on-surface)",
                          }}
                        >
                          <Ticket className="w-3 h-3" aria-hidden="true" />
                          {soldOut
                            ? "Sold Out"
                            : `${ev.available_tickets} / ${ev.total_tickets} left`}
                        </span>
                      </div>
                    </div>

                    {/* Inventory availability bar */}
                    <div className="mt-4 h-1.5 w-full rounded-full bg-black/15 overflow-hidden">
                      <motion.div
                        className="h-full rounded-full"
                        initial={{ width: 0 }}
                        animate={{ width: `${pct}%` }}
                        transition={M3_TRANSITION.emphasized}
                        style={{
                          backgroundColor: soldOut
                            ? "var(--md-sys-color-error)"
                            : isSelected
                              ? "var(--md-sys-color-primary)"
                              : "var(--md-sys-color-secondary)",
                        }}
                      />
                    </div>
                  </motion.button>
                );
              })}
            </AnimatePresence>
          )}
        </motion.div>

        {/* Right Detail / Supporting Checkout Pane */}
        <div className="lg:col-span-5 lg:sticky lg:top-6">
          <AnimatePresence mode="wait">
            {confirmedBooking ? (
              <DigitalPassReveal
                key={`pass-${confirmedBooking.booking_id}-${confirmedBooking.idempotent_replay}`}
                booking={confirmedBooking}
                meta={confirmedMeta}
                replaying={replaying}
                onReplayIdempotency={handleReplayIdempotency}
                onReset={() => {
                  setConfirmedBooking(null);
                  setIdempotencyKey(makeUuid());
                }}
              />
            ) : activeEvent ? (
              <motion.div
                key={activeEvent.event_id}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={M3_TRANSITION.emphasized}
                className="rounded-3xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-5 space-y-5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--md-sys-color-primary)] uppercase tracking-wider">
                      Seat Selection &amp; Atomic Checkout
                    </div>
                    <h2 className="text-xl font-bold mt-0.5">{activeEvent.title}</h2>
                  </div>
                  <span className="shrink-0 whitespace-nowrap inline-flex items-center text-xs font-mono-code font-semibold px-3 py-1 rounded-full bg-[var(--md-sys-color-surface-container-high)]">
                    {activeEvent.available_tickets} open
                  </span>
                </div>

                {/* Seat Matrix by Tier */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[var(--md-sys-color-on-surface-variant)]">
                    <span>Choose a seat ({tickets.length} total)</span>
                    {loadingTickets && <span>Syncing...</span>}
                  </div>

                  {groupedTickets.map(([tier, tierTickets]) => (
                    <div key={tier} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold">{tier}</span>
                        <span className="font-mono-code text-[var(--md-sys-color-on-surface-variant)]">
                          EGP {tierTickets[0]?.price.toFixed(0)}
                        </span>
                      </div>
                      <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
                        {tierTickets.map((t) => {
                          const booked = t.status !== "available";
                          const selected = selectedTicketId === t.ticket_id;
                          return (
                            <motion.button
                              key={t.ticket_id}
                              type="button"
                              disabled={booked}
                              whileTap={booked ? undefined : { scale: 0.94 }}
                              onClick={() => setSelectedTicketId(t.ticket_id)}
                              aria-label={`Seat ${t.seat_label}, ${t.tier}, ${booked ? "Booked" : "Available"}`}
                              className="min-h-[44px] rounded-xl text-xs font-mono-code font-semibold flex items-center justify-center gap-1 border cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 transition-colors"
                              style={{
                                backgroundColor: selected
                                  ? "var(--md-sys-color-primary)"
                                  : booked
                                    ? "var(--md-sys-color-surface-container)"
                                    : "var(--md-sys-color-surface)",
                                color: selected
                                  ? "var(--md-sys-color-on-primary)"
                                  : "var(--md-sys-color-on-surface)",
                                borderColor: selected
                                  ? "var(--md-sys-color-primary)"
                                  : "var(--md-sys-color-outline-variant)",
                              }}
                            >
                              {booked && <Lock className="w-3 h-3" aria-hidden="true" />}
                              <span>{t.seat_label}</span>
                            </motion.button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Authenticated Attendee Session / Inline Sign-In */}
                <div className="space-y-3 pt-2 border-t border-[var(--md-sys-color-outline-variant)]">
                  {currentUser ? (
                    <>
                      <div className="rounded-2xl p-3.5 bg-[var(--md-sys-color-surface-container)] border border-[var(--md-sys-color-outline-variant)] flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-9 h-9 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] grid place-items-center text-xs font-extrabold shrink-0">
                            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-bold truncate">
                              Signed in as {currentUser.name}
                            </div>
                            <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] truncate">
                              {currentUser.email}
                            </div>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={handleLogoutInline}
                          className="min-h-[36px] px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1 border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface)] cursor-pointer shrink-0"
                        >
                          <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Switch</span>
                        </button>
                      </div>

                      {/* Idempotency Key Control */}
                      <div className="rounded-2xl p-3 bg-[var(--md-sys-color-surface-container)] border border-[var(--md-sys-color-outline-variant)] space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold flex items-center gap-1.5">
                            <KeyRound className="w-3.5 h-3.5 text-[var(--md-sys-color-secondary)]" />
                            Transaction Idempotency Key
                          </span>
                          <button
                            type="button"
                            onClick={() => setIdempotencyKey(makeUuid())}
                            className="text-xs font-semibold text-[var(--md-sys-color-primary)] cursor-pointer hover:underline"
                          >
                            Regenerate
                          </button>
                        </div>
                        <div className="font-mono-code text-[11.5px] text-[var(--md-sys-color-on-surface-variant)] break-all">
                          {idempotencyKey}
                        </div>
                      </div>

                      {/* Single Dominant Primary CTA */}
                      <button
                        type="button"
                        disabled={submitting || activeEvent.available_tickets === 0}
                        onClick={handleBookTicket}
                        className="m3-state-layer w-full min-h-[52px] px-6 rounded-full font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
                      >
                        {submitting ? (
                          <>
                            <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                            <span>Committing Distributed Transaction...</span>
                          </>
                        ) : activeEvent.available_tickets === 0 ? (
                          <span>Event Sold Out</span>
                        ) : selectedTicket ? (
                          <span>
                            Confirm Seat {selectedTicket.seat_label} • EGP{" "}
                            {selectedTicket.price.toFixed(0)}
                          </span>
                        ) : (
                          <span>Confirm Next Available Seat</span>
                        )}
                      </button>
                    </>
                  ) : authLoaded ? (
                    <AuthCard
                      compact
                      onSuccess={(user, meta) => {
                        setCurrentUser(user);
                        notify(
                          `Signed in as ${user.name}${meta?.servingNode ? ` via Node #${meta.servingNode}` : ""}`,
                          "success"
                        );
                      }}
                    />
                  ) : (
                    <div className="text-xs text-[var(--md-sys-color-on-surface-variant)] py-2">
                      Checking session...
                    </div>
                  )}
                </div>
              </motion.div>
            ) : null}
          </AnimatePresence>
        </div>
      </div>
    </AppShell>
  );
}
