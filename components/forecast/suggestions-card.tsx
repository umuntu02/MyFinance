"use client";

import { useMemo } from "react";
import { Check, Loader2, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { linkOccurrence, rejectCandidate } from "@/app/actions/schedule";
import { displayName, findMatches, matchableTxs } from "@/lib/schedule";
import { SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/hooks/use-format";
import type { Run } from "./shared";

// Phase 5: imported operations that look like a scheduled payment but with a
// doubt (amount far off, several possible payments): the user picks the
// right one, or says it is not it. Unambiguous pairs are linked on load and
// at import, so they never wait here.

export function SuggestionsCard({ run, busy }: { run: Run; busy: string | null }) {
  const recurrings = useFinanceStore((s) => s.recurrings);
  const occurrences = useFinanceStore((s) => s.occurrences);
  const incomes = useFinanceStore((s) => s.incomes);
  const expenses = useFinanceStore((s) => s.expenses);
  const t = useTranslations("forecast");
  const fmt = useFormat();

  const suggestions = useMemo(() => {
    const { auto, ask } = findMatches({ occurrences, recurrings, txs: matchableTxs(incomes, expenses, occurrences) });
    const all = [
      ...ask,
      ...auto.map((l) => ({ occurrenceId: l.occurrenceId, candidates: [{ ...l, label: "", strong: true }] })),
    ];
    return all.flatMap((s) => {
      const o = occurrences.find((x) => x.id === s.occurrenceId);
      const r = o && recurrings.find((x) => x.id === o.recurringId);
      if (!o || !r) return [];
      const label = (txId: string, type: "income" | "expense") =>
        type === "expense" ? expenses.find((e) => e.id === txId)?.description ?? "" : incomes.find((i) => i.id === txId)?.source ?? "";
      return [{ o, r, candidates: s.candidates.map((c) => ({ ...c, label: c.label || label(c.txId, c.type) })) }];
    });
  }, [occurrences, recurrings, incomes, expenses]);

  if (suggestions.length === 0) return null;

  return (
    <SectionCard title={t("toConfirmTitle", { count: suggestions.length })} className="mb-4">
      <p className="mb-3 text-xs text-muted-foreground">{t("toConfirmHint")}</p>
      <ul className="-mx-5 divide-y divide-border px-5">
        {suggestions.map(({ o, r, candidates }) => (
          <li key={o.id} className="py-3">
            <p className="text-sm font-medium" title={r.label}>{displayName(r.label)}</p>
            <p className="mb-2 text-xs text-muted-foreground">
              {t("expected", { amount: fmt.money(o.amount), date: fmt.date(o.dueDate) })}
            </p>
            <ul className="space-y-1.5">
              {candidates.map((c) => {
                const key = `${o.id}|${c.txId}`;
                return (
                  <li key={c.txId} className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 px-3 py-2">
                    <span className="w-16 shrink-0 text-xs text-muted-foreground">{fmt.dateShort(c.date)}</span>
                    <span className="min-w-0 flex-1 truncate text-sm" title={c.label}>{c.label}</span>
                    <span className={`shrink-0 text-sm tabular-nums ${c.strong ? "" : "font-medium text-brand-gold"}`}>{fmt.money(c.amount)}</span>
                    <div className="flex shrink-0 gap-1">
                      <Button size="sm" className="h-7 gap-1 px-2 cursor-pointer" disabled={busy !== null} onClick={() => run(key, () => linkOccurrence(o.id, c.txId))}>
                        {busy === key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                        {t("thisIsIt")}
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 cursor-pointer text-muted-foreground" disabled={busy !== null} onClick={() => run(`${key}|no`, () => rejectCandidate(o.id, c.txId))}>
                        <X className="h-3.5 w-3.5" />
                        {t("notThis")}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
