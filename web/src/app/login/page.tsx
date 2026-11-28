"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { AuthCard } from "@/components/AuthCard";
import { M3_TRANSITION } from "@/lib/motion";

export default function LoginPage() {
  const router = useRouter();

  return (
    <main className="min-h-screen flex flex-col items-center justify-center px-4 py-8 sm:py-12 bg-[var(--md-sys-color-surface)] text-[var(--md-sys-color-on-surface)]">
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={M3_TRANSITION.emphasized}
        className="w-full max-w-md flex flex-col items-center gap-6"
      >
        <div className="text-center space-y-2">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-[var(--md-sys-color-primary-container)] text-[var(--md-sys-color-on-primary-container)]">
            <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
            <span>CockroachDB Distributed Session Auth</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            Welcome to Royal Pass
          </h1>
          <p className="text-sm text-[var(--md-sys-color-on-surface-variant)]">
            Sign in or create an account to reserve seats and manage your passes across the 3-node cluster.
          </p>
        </div>

        <AuthCard
          onSuccess={() => {
            router.push("/");
            router.refresh();
          }}
        />

        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--md-sys-color-on-surface-variant)] hover:text-[var(--md-sys-color-on-surface)] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Back to Events</span>
        </Link>
      </motion.div>
    </main>
  );
}
