"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";

// ─────────────────────────────────────────────────────────────────────────────
// Undoable actions (deletions).
//
// A deletion is applied to the screen at once but only sent to the server after
// UNDO_DELAY_MS. Until then a toast offers "Undo", which simply puts the item
// back: the database was never touched. When the delay ends — or another
// deletion is scheduled, or the user leaves the app — the pending one is
// committed. If the server refuses it, the item is restored and an error shown.
// Failure modes are safe: a commit that never reaches the server (tab closed
// mid-delay) leaves the row in the database, it never loses data.
//
// Mounted once in the (app) layout so a pending deletion survives navigation.
// ─────────────────────────────────────────────────────────────────────────────

export const UNDO_DELAY_MS = 5000;

export type UndoableAction = {
  /** Text shown in the toast, e.g. "Deleted: Groceries". */
  message: string;
  /** Persist the action (server call). Runs once, after the delay. */
  commit: () => Promise<unknown>;
  /** Revert the optimistic change on screen. */
  undo: () => void;
  /** Shown if the commit fails (the change is then undone). Default: deletion failed. */
  failedMessage?: string;
};

type Pending = UndoableAction & { id: number };

const UndoContext = createContext<((action: UndoableAction) => void) | null>(null);

export function useUndoable() {
  const ctx = useContext(UndoContext);
  if (!ctx) throw new Error("useUndoable must be used inside <UndoProvider>");
  return ctx;
}

export function UndoProvider({ children }: { children: React.ReactNode }) {
  const t = useTranslations("common");
  const [toast, setToast] = useState<Pending | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextId = useRef(1);

  const commit = useCallback((p: Pending) => {
    p.commit().catch(() => {
      p.undo();
      setFailed(p.failedMessage ?? t("deleteFailed"));
    });
  }, [t]);

  // Commit whatever is pending right now (delay elapsed, new action, leaving).
  const flush = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const p = pendingRef.current;
    pendingRef.current = null;
    setToast(null);
    if (p) commit(p);
  }, [commit]);

  const schedule = useCallback(
    (action: UndoableAction) => {
      flush();
      const p: Pending = { ...action, id: nextId.current++ };
      pendingRef.current = p;
      setFailed(null);
      setToast(p);
      timerRef.current = setTimeout(flush, UNDO_DELAY_MS);
    },
    [flush],
  );

  function undo() {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    const p = pendingRef.current;
    pendingRef.current = null;
    setToast(null);
    p?.undo();
  }

  // Leaving the page or the app: send the pending deletion right away.
  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [flush]);

  // Hide the error notice after a while.
  useEffect(() => {
    if (!failed) return;
    const id = setTimeout(() => setFailed(null), UNDO_DELAY_MS);
    return () => clearTimeout(id);
  }, [failed]);

  return (
    <UndoContext.Provider value={schedule}>
      {children}
      <div
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4"
      >
        {toast && (
          <div
            key={toast.id}
            className="pointer-events-auto w-full max-w-md overflow-hidden rounded-xl border border-border bg-card text-sm shadow-lg"
          >
            <div className="flex items-center gap-3 px-4 py-3">
              <span className="min-w-0 flex-1 truncate text-foreground">{toast.message}</span>
              <Button size="sm" variant="outline" className="gap-1.5 cursor-pointer" onClick={undo}>
                <Undo2 className="h-3.5 w-3.5" />
                {t("undo")}
              </Button>
            </div>
            {/* Countdown: shrinks to zero over the undo delay. */}
            <div
              className="h-1 origin-left bg-brand-gold"
              style={{ animation: `undo-countdown ${UNDO_DELAY_MS}ms linear forwards` }}
            />
          </div>
        )}
        {!toast && failed && (
          <div className="pointer-events-auto w-full max-w-md rounded-xl border border-destructive/30 bg-card px-4 py-3 text-sm text-destructive shadow-lg">
            {failed}
          </div>
        )}
      </div>
    </UndoContext.Provider>
  );
}
