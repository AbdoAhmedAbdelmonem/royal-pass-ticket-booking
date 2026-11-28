"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  CheckCircle2,
  LogIn,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Server,
  Sun,
  Ticket,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { UserItem } from "@/lib/cockroach";
import { M3_TRANSITION } from "@/lib/motion";

export interface SnackbarMessage {
  id: string;
  text: string;
  tone?: "info" | "success" | "error";
}

interface AppShellProps {
  children: React.ReactNode;
  clusterSummary?: {
    liveNodes: number;
    totalNodes: number;
    lbHealthy?: boolean;
  };
  currentUser?: UserItem | null;
  onUserChange?: (user: UserItem | null) => void;
  snackbar?: SnackbarMessage | null;
  onDismissSnackbar?: () => void;
}

const NAV_ITEMS = [
  { href: "/", label: "Discover", icon: Ticket, short: "Events" },
  { href: "/bookings", label: "My Passes", icon: CheckCircle2, short: "Passes" },
  { href: "/cluster", label: "Cluster Lab", icon: Activity, short: "Cluster" },
];

export function AppShell({
  children,
  clusterSummary,
  currentUser,
  onUserChange,
  snackbar,
  onDismissSnackbar,
}: AppShellProps) {
  const pathname = usePathname();
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  const [collapsed, setCollapsed] = useState(false);
  const [fetchedUser, setFetchedUser] = useState<UserItem | null>(null);

  const activeUser = currentUser !== undefined ? currentUser : fetchedUser;

  useEffect(() => {
    const current = document.documentElement.getAttribute("data-theme");
    if (current === "light" || current === "dark") {
      setTheme(current);
    }
    try {
      if (localStorage.getItem("royalpass-sidebar-collapsed") === "1") {
        setCollapsed(true);
      }
    } catch {
      // Ignore storage errors
    }
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("royalpass-sidebar-collapsed", next ? "1" : "0");
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    if (currentUser !== undefined) return;
    let cancelled = false;
    fetch("/api/auth/me", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && d?.ok) setFetchedUser(d.user ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  const handleLogout = async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      if (currentUser === undefined) setFetchedUser(null);
      onUserChange?.(null);
    } catch {
      // Ignore network error
    }
  };

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("royalpass-theme", next);
    } catch {
      // Ignore storage errors
    }
  };

  const liveCount = clusterSummary?.liveNodes ?? 3;
  const totalCount = clusterSummary?.totalNodes ?? 3;

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[var(--md-sys-color-surface)] text-[var(--md-sys-color-on-surface)]">
      {/* Desktop / Tablet Collapsible M3 Navigation Rail */}
      <aside
        aria-label="Primary navigation"
        className={`hidden md:flex shrink-0 flex-col justify-between border-r border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] px-3 py-5 sticky top-0 h-screen transition-[width] duration-300 ease-[cubic-bezier(0.05,0.7,0.1,1)] ${
          collapsed ? "w-[88px]" : "w-[236px]"
        }`}
      >
        <div className="flex flex-col gap-5">
          <div
            className={`flex items-center gap-2 ${
              collapsed ? "flex-col justify-center" : "justify-between px-1"
            }`}
          >
            <Link
              href="/"
              className="flex items-center gap-3 p-1.5 rounded-2xl focus-visible:outline-none min-w-0"
              title="Royal Pass Home"
            >
              <div className="w-10 h-10 rounded-xl bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)] grid place-items-center font-bold text-base shrink-0">
                RP
              </div>
              {!collapsed && (
                <div className="leading-tight truncate">
                  <div className="font-bold text-base tracking-tight">Royal Pass</div>
                  <div className="text-xs text-[var(--md-sys-color-on-surface-variant)]">
                    CockroachDB
                  </div>
                </div>
              )}
            </Link>

            <button
              type="button"
              onClick={toggleCollapsed}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-expanded={!collapsed}
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="m3-state-layer min-w-[40px] min-h-[40px] rounded-full grid place-items-center text-[var(--md-sys-color-on-surface-variant)] hover:bg-[var(--md-sys-color-surface-container)] cursor-pointer shrink-0"
            >
              {collapsed ? (
                <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
              ) : (
                <PanelLeftClose className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>

          <nav className="flex flex-col gap-1.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  title={item.label}
                  className={`relative flex items-center min-h-[48px] rounded-full text-sm font-semibold transition-colors ${
                    collapsed
                      ? "flex-col justify-center px-1.5 py-1.5"
                      : "flex-row gap-3 px-4 justify-start"
                  }`}
                  style={{
                    color: active
                      ? "var(--md-sys-color-on-secondary-container)"
                      : "var(--md-sys-color-on-surface-variant)",
                  }}
                >
                  {active && (
                    <motion.span
                      layoutId="m3-nav-pill-desktop"
                      transition={M3_TRANSITION.expressive}
                      className="absolute inset-0 rounded-full bg-[var(--md-sys-color-secondary-container)]"
                      aria-hidden="true"
                    />
                  )}
                  <Icon className="w-5 h-5 relative z-10 shrink-0" aria-hidden="true" />
                  <span
                    className={`relative z-10 ${
                      collapsed ? "text-[10.5px] mt-1 leading-none" : "text-sm"
                    }`}
                  >
                    {collapsed ? item.short : item.label}
                  </span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex flex-col gap-2.5">
          {activeUser ? (
            collapsed ? (
              <div className="flex flex-col items-center gap-2">
                <div
                  title={`${activeUser.name} (${activeUser.email})`}
                  className="w-10 h-10 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] grid place-items-center text-xs font-extrabold"
                >
                  {activeUser.name
                    .split(" ")
                    .map((p) => p[0])
                    .join("")
                    .slice(0, 2)
                    .toUpperCase()}
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  title="Sign Out"
                  aria-label="Sign out"
                  className="m3-state-layer min-w-[44px] min-h-[44px] rounded-full grid place-items-center border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)] cursor-pointer"
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-2 px-3 py-2.5 rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] grid place-items-center text-xs font-extrabold shrink-0">
                    {activeUser.name
                      .split(" ")
                      .map((p) => p[0])
                      .join("")
                      .slice(0, 2)
                      .toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">{activeUser.name}</div>
                    <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] truncate">
                      {activeUser.email}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-full min-h-[36px] px-3 rounded-full text-xs font-semibold flex items-center justify-center gap-1.5 bg-[var(--md-sys-color-surface-container-high)] hover:opacity-90 cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Sign Out</span>
                </button>
              </div>
            )
          ) : (
            <Link
              href="/login"
              title="Sign In / Sign Up"
              aria-label="Sign In or Sign Up"
              className={`flex items-center min-h-[48px] rounded-full bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)] text-xs font-bold ${
                collapsed ? "justify-center px-2" : "justify-start gap-2.5 px-3.5"
              }`}
            >
              <LogIn className="w-4 h-4 shrink-0" aria-hidden="true" />
              {!collapsed && <span>Sign In / Sign Up</span>}
            </Link>
          )}

          <Link
            href="/cluster"
            title={`${liveCount}/${totalCount} Nodes Live`}
            className={`flex items-center rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)] hover:bg-[var(--md-sys-color-surface-container-high)] transition-colors ${
              collapsed
                ? "justify-center flex-col py-2 px-1 gap-0.5"
                : "gap-2.5 px-3 py-2.5"
            }`}
          >
            <Server
              className="w-4 h-4 shrink-0"
              style={{
                color:
                  liveCount >= 2
                    ? "var(--md-sys-color-success)"
                    : "var(--md-sys-color-error)",
              }}
              aria-hidden="true"
            />
            {collapsed ? (
              <span className="text-[10px] font-mono-code font-bold">
                {liveCount}/{totalCount}
              </span>
            ) : (
              <div className="min-w-0">
                <div className="text-xs font-semibold">
                  {liveCount}/{totalCount} Nodes Live
                </div>
                <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)] font-mono-code">
                  LB :26250 {clusterSummary?.lbHealthy === false ? "(Failover)" : "Active"}
                </div>
              </div>
            )}
          </Link>

          <button
            type="button"
            onClick={toggleTheme}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            className={`m3-state-layer flex items-center min-h-[48px] rounded-full border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)] text-sm font-medium text-[var(--md-sys-color-on-surface)] cursor-pointer ${
              collapsed ? "justify-center px-2" : "justify-start gap-3 px-3.5"
            }`}
          >
            {theme === "dark" ? (
              <Sun className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <Moon className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            {!collapsed && (
              <span>{theme === "dark" ? "Light theme" : "Dark theme"}</span>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content Region */}
      <div className="flex-1 flex flex-col min-w-0 pb-24 md:pb-8">
        {/* Compact Top Bar on Mobile */}
        <header className="md:hidden flex items-center justify-between px-4 py-3 border-b border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] sticky top-0 z-20">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)] grid place-items-center font-bold text-sm">
              RP
            </div>
            <div>
              <div className="font-bold text-sm">Royal Pass</div>
              <div className="text-[11px] text-[var(--md-sys-color-on-surface-variant)]">
                {liveCount}/{totalCount} Nodes • LB :26250
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {activeUser ? (
              <button
                type="button"
                onClick={handleLogout}
                aria-label="Sign out"
                className="min-h-[44px] px-3 rounded-full text-xs font-semibold flex items-center gap-1.5 bg-[var(--md-sys-color-surface-container)] border border-[var(--md-sys-color-outline-variant)] cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            ) : (
              <Link
                href="/login"
                className="min-h-[44px] px-3.5 rounded-full text-xs font-bold flex items-center gap-1.5 bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]"
              >
                <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign In</span>
              </Link>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
              className="min-w-[48px] min-h-[48px] rounded-full grid place-items-center bg-[var(--md-sys-color-surface-container)] border border-[var(--md-sys-color-outline-variant)] cursor-pointer"
            >
              {theme === "dark" ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1360px] mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {children}
        </main>
      </div>

      {/* Mobile M3 Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)] flex justify-around px-2 py-1.5"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              className="relative flex flex-col items-center justify-center min-w-[72px] min-h-[52px] px-4 rounded-full"
              style={{
                color: active
                  ? "var(--md-sys-color-on-secondary-container)"
                  : "var(--md-sys-color-on-surface-variant)",
              }}
            >
              {active && (
                <motion.span
                  layoutId="m3-nav-pill-mobile"
                  transition={M3_TRANSITION.expressive}
                  className="absolute inset-x-1 top-1 bottom-1 rounded-full bg-[var(--md-sys-color-secondary-container)]"
                  aria-hidden="true"
                />
              )}
              <Icon className="w-5 h-5 relative z-10" aria-hidden="true" />
              <span className="text-[11px] font-semibold relative z-10 mt-0.5">
                {item.short}
              </span>
            </Link>
          );
        })}
      </nav>

      {/* M3 Snackbar */}
      <AnimatePresence>
        {snackbar && (
          <motion.div
            key={snackbar.id}
            initial={{ opacity: 0, y: 20, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.96 }}
            transition={M3_TRANSITION.emphasized}
            role="status"
            aria-live="polite"
            className="fixed bottom-20 md:bottom-6 right-4 md:right-6 z-50 max-w-md flex items-center gap-3 px-4 py-3 rounded-2xl border shadow-lg"
            style={{
              backgroundColor:
                snackbar.tone === "error"
                  ? "var(--md-sys-color-error-container)"
                  : snackbar.tone === "success"
                    ? "var(--md-sys-color-success-container)"
                    : "var(--md-sys-color-surface-container-highest)",
              color:
                snackbar.tone === "error"
                  ? "var(--md-sys-color-on-error-container)"
                  : snackbar.tone === "success"
                    ? "var(--md-sys-color-on-success-container)"
                    : "var(--md-sys-color-on-surface)",
              borderColor: "var(--md-sys-color-outline-variant)",
            }}
          >
            <span className="text-sm font-medium flex-1">{snackbar.text}</span>
            {onDismissSnackbar && (
              <button
                type="button"
                onClick={onDismissSnackbar}
                aria-label="Dismiss notification"
                className="min-w-[36px] min-h-[36px] rounded-full grid place-items-center hover:bg-black/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
