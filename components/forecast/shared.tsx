"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { FinanceSnapshot } from "@/store/useFinanceStore";

// Shared bits of the forecast page (phase 5).

export const SELECT_CLASS =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer";

/** Runs a server action that returns a fresh snapshot; false when it failed. */
export type Run = (key: string, action: () => Promise<FinanceSnapshot | void>) => Promise<boolean>;

export type BadgeKind = "toPay" | "late" | "paid" | "cancelled" | "neutral";

const BADGE: Record<BadgeKind, string> = {
  toPay: "bg-brand-gold/15 text-foreground",
  late: "bg-expense/10 text-expense",
  paid: "bg-income/10 text-income",
  cancelled: "bg-muted text-muted-foreground line-through",
  neutral: "bg-muted text-muted-foreground",
};

export function StatusBadge({ kind, children }: { kind: BadgeKind; children: ReactNode }) {
  return (
    <span className={cn("inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-medium", BADGE[kind])}>
      {children}
    </span>
  );
}

export function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-muted-foreground" htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
