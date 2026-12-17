"use client";

import { useMemo, useState } from "react";
import { ArrowRightLeft, Check, Loader2, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { applyConversion, keepConversion, undoConversion } from "@/app/actions/schedule";
import { displayName, planConversion, type ConversionLine } from "@/lib/schedule";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/hooks/use-format";
import { StatusBadge, type Run } from "./shared";

// Phase 5: one-off conversion of the old "À payer - …" pending expenses into
// scheduled payments. The preview lists what each line becomes; nothing
// changes before the user confirms, and the conversion can be undone exactly
// until the user keeps it.

export function ConversionCard({ run, busy }: { run: Run; busy: string | null }) {
  const expenses = useFinanceStore((s) => s.expenses);
  const recurrings = useFinanceStore((s) => s.recurrings);
  const occurrences = useFinanceStore((s) => s.occurrences);
  const tontines = useFinanceStore((s) => s.tontines);
  const conversion = useFinanceStore((s) => s.conversion);
  const t = useTranslations("forecast");
  const fmt = useFormat();

  const [open, setOpen] = useState(false);
  // Keywords edited in the preview, per line (comma-separated text).
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [confirmUndo, setConfirmUndo] = useState(false);
  const lines = useMemo(
    () => planConversion({ expenses, recurrings, occurrences, tontines }),
    [expenses, recurrings, occurrences, tontines],
  );
  const convertible = lines.filter((l) => l.action.kind !== "skip");
  const recurringLabel = (id: string) => recurrings.find((r) => r.id === id)?.label ?? "";

  if (conversion) {
    return (
      <div className="mb-4 flex flex-col gap-3 rounded-xl border border-income/40 bg-income/10 px-4 py-3 text-sm sm:flex-row sm:items-center">
        <Check className="h-4 w-4 shrink-0 text-income" />
        <p className="flex-1">{t("convDone", { expenses: conversion.expenses, charges: conversion.charges })}</p>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" className="h-8 gap-1 cursor-pointer" disabled={busy !== null} onClick={() => setConfirmUndo(true)}>
            {busy === "undo-conv" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
            {t("convUndo")}
          </Button>
          <Button size="sm" variant="ghost" className="h-8 cursor-pointer" disabled={busy !== null} onClick={() => run("keep-conv", () => keepConversion(conversion.id))}>
            {t("convKeep")}
          </Button>
        </div>
        <ConfirmDialog
          open={confirmUndo}
          onOpenChange={setConfirmUndo}
          title={t("convUndoTitle")}
          description={t("convUndoDesc")}
          confirmLabel={t("convUndo")}
          destructive={false}
          onConfirm={() => void run("undo-conv", () => undoConversion(conversion.id))}
        />
      </div>
    );
  }

  if (lines.length === 0) return null;

  function describe(l: ConversionLine) {
    switch (l.action.kind) {
      case "new":
        return t("convNewDay", { day: l.action.day });
      case "attach":
        return t("convAttach", { label: displayName(recurringLabel(l.action.recurringId) || l.action.label) });
      case "tontine":
        return l.action.round && l.action.beneficiary
          ? t("convTontineRound", { round: l.action.round, name: l.action.tontineName, beneficiary: l.action.beneficiary })
          : t("convTontine", { name: l.action.tontineName });
      case "skip":
        return t("convSkip");
    }
  }

  return (
    <div className="mb-4 rounded-xl border border-brand-gold/40 bg-brand-gold/10 px-4 py-3 text-sm">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <ArrowRightLeft className="h-4 w-4 shrink-0 text-brand-gold" />
        <div className="flex-1">
          <p className="font-medium">{t("convTitle", { count: lines.length })}</p>
          <p className="text-xs text-muted-foreground">{t("convIntro")}</p>
        </div>
        <Button size="sm" variant="outline" className="h-8 shrink-0 cursor-pointer" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {open ? t("convHide") : t("convSee")}
        </Button>
      </div>

      {open && (
        <div className="mt-3">
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {lines.map((l) => (
              <li key={l.expenseId} className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2">
                <span className="w-16 shrink-0 pt-0.5 text-xs text-muted-foreground">{fmt.dateShort(l.date)}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium">{l.name}</p>
                    {l.action.kind === "skip" && <StatusBadge kind="late">{t("convSkipBadge")}</StatusBadge>}
                    {l.existing && <StatusBadge kind="neutral">{t("convExisting")}</StatusBadge>}
                  </div>
                  <p className="text-xs text-muted-foreground">{describe(l)}</p>
                </div>
                <span className="shrink-0 text-sm tabular-nums text-expense">{fmt.signedMoney(l.amount, "-")}</span>
                {(l.action.kind === "new" || l.action.kind === "attach") && (
                  <label className="flex basis-full items-center gap-2 text-xs text-muted-foreground sm:pl-19">
                    <span className="shrink-0">{t("convKeywords")}</span>
                    <Input
                      className="h-7 min-w-0 flex-1 text-xs"
                      value={edits[l.expenseId] ?? l.action.keywords.join(", ")}
                      onChange={(e) => setEdits((x) => ({ ...x, [l.expenseId]: e.target.value }))}
                      aria-label={`${t("convKeywords")} ${l.name}`}
                    />
                  </label>
                )}
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <p className="flex-1 text-xs text-muted-foreground">{t("convKeywordsHint")} {t("convSafety")}</p>
            <Button
              size="sm" className="h-8 gap-1 cursor-pointer" disabled={busy !== null || convertible.length === 0}
              onClick={async () => {
                // The keywords shown (edited or proposed) are the ones applied.
                const keywords: Record<string, string[]> = {};
                for (const l of convertible) {
                  if (l.action.kind !== "new" && l.action.kind !== "attach") continue;
                  const text = edits[l.expenseId] ?? l.action.keywords.join(", ");
                  const list = text.split(",").map((k) => k.trim()).filter(Boolean).slice(0, 5);
                  if (list.length) keywords[l.expenseId] = list;
                }
                if (await run("apply-conv", () => applyConversion(convertible.map((l) => l.expenseId), keywords))) {
                  setOpen(false);
                  setEdits({});
                }
              }}
            >
              {busy === "apply-conv" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              {t("convApply", { count: convertible.length })}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
