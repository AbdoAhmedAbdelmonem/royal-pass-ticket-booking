"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  AlertCircle,
  Eye,
  EyeOff,
  LogIn,
  RefreshCw,
  Sparkles,
  UserPlus,
} from "lucide-react";
import { useState } from "react";
import type { TxMeta, UserItem } from "@/lib/cockroach";
import { M3_TRANSITION } from "@/lib/motion";

interface AuthCardProps {
  compact?: boolean;
  defaultMode?: "login" | "signup";
  onSuccess: (user: UserItem, meta?: TxMeta) => void;
}

export function AuthCard({
  compact = false,
  defaultMode = "login",
  onSuccess,
}: AuthCardProps) {
  const [mode, setMode] = useState<"login" | "signup">(defaultMode);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const endpoint = mode === "signup" ? "/api/auth/signup" : "/api/auth/login";
      const body =
        mode === "signup" ? { name, email, password } : { email, password };
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Authentication failed");
      }
      onSuccess(data.user, data.meta);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  };

  const fillDemoAccount = () => {
    setMode("login");
    setEmail("omar.hassan@alexu.edu.eg");
    setPassword("demo1234");
    setError(null);
  };

  return (
    <div
      className={
        compact
          ? "rounded-2xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container)] p-4 space-y-3.5"
          : "rounded-3xl border border-[var(--md-sys-color-outline-variant)] bg-[var(--md-sys-color-surface-container-low)] p-6 sm:p-7 space-y-5 max-w-md w-full mx-auto"
      }
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className={compact ? "text-sm font-bold" : "text-xl font-extrabold tracking-tight"}>
            {mode === "login" ? "Sign in to your account" : "Create your Royal Pass account"}
          </h2>
          <p className="text-xs text-[var(--md-sys-color-on-surface-variant)] mt-0.5">
            {mode === "login"
              ? "Book seats and track confirmed distributed passes."
              : "Stored in CockroachDB with salted scrypt hashing."}
          </p>
        </div>
        <button
          type="button"
          onClick={fillDemoAccount}
          className="text-[11px] font-semibold px-2.5 py-1.5 rounded-full bg-[var(--md-sys-color-tertiary-container)] text-[var(--md-sys-color-on-tertiary-container)] inline-flex items-center gap-1 shrink-0 cursor-pointer hover:opacity-90"
        >
          <Sparkles className="w-3 h-3" aria-hidden="true" />
          Demo Fill
        </button>
      </div>

      {/* M3 Segmented Pill Switch */}
      <div
        role="tablist"
        aria-label="Authentication mode"
        className="grid grid-cols-2 p-1 rounded-full bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline-variant)]"
      >
        {(["login", "signup"] as const).map((tab) => {
          const active = mode === tab;
          return (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                setMode(tab);
                setError(null);
              }}
              className="relative min-h-[40px] rounded-full text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
              style={{
                color: active
                  ? "var(--md-sys-color-on-secondary-container)"
                  : "var(--md-sys-color-on-surface-variant)",
              }}
            >
              {active && (
                <motion.span
                  layoutId={compact ? "auth-pill-compact" : "auth-pill-full"}
                  transition={M3_TRANSITION.expressive}
                  className="absolute inset-0 rounded-full bg-[var(--md-sys-color-secondary-container)]"
                  aria-hidden="true"
                />
              )}
              <span className="relative z-10 inline-flex items-center gap-1.5">
                {tab === "login" ? (
                  <>
                    <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                    Sign In
                  </>
                ) : (
                  <>
                    <UserPlus className="w-3.5 h-3.5" aria-hidden="true" />
                    Sign Up
                  </>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <AnimatePresence mode="wait">
        {error && (
          <motion.div
            key="auth-err"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            role="alert"
            className="rounded-xl p-3 text-xs font-medium flex items-start gap-2"
            style={{
              backgroundColor: "var(--md-sys-color-error-container)",
              color: "var(--md-sys-color-on-error-container)",
            }}
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </motion.div>
        )}
      </AnimatePresence>

      <form onSubmit={handleSubmit} className="space-y-3">
        {mode === "signup" && (
          <label className="flex flex-col gap-1 text-xs font-semibold">
            Full Name
            <input
              required
              minLength={2}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., Omar Hassan"
              autoComplete="name"
              className="min-h-[46px] px-3.5 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-sm font-normal"
            />
          </label>
        )}

        <label className="flex flex-col gap-1 text-xs font-semibold">
          Email Address
          <input
            required
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@alexu.edu.eg"
            autoComplete="email"
            className="min-h-[46px] px-3.5 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-sm font-normal"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-semibold">
          Password
          <div className="relative">
            <input
              required
              minLength={6}
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 6 characters"
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              className="w-full min-h-[46px] pl-3.5 pr-11 rounded-xl bg-[var(--md-sys-color-surface)] border border-[var(--md-sys-color-outline)] text-sm font-normal"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute right-1 top-1/2 -translate-y-1/2 w-10 h-10 rounded-full grid place-items-center text-[var(--md-sys-color-on-surface-variant)] cursor-pointer hover:bg-black/10"
            >
              {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </label>

        <button
          type="submit"
          disabled={submitting}
          className="m3-state-layer w-full min-h-[48px] px-5 rounded-full font-bold text-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 bg-[var(--md-sys-color-primary)] text-[var(--md-sys-color-on-primary)]"
        >
          {submitting ? (
            <>
              <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
              <span>{mode === "signup" ? "Creating Account..." : "Signing In..."}</span>
            </>
          ) : mode === "signup" ? (
            <span>Create Account &amp; Continue</span>
          ) : (
            <span>Sign In</span>
          )}
        </button>
      </form>
    </div>
  );
}
