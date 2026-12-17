"use client";

import { useMemo, useState } from "react";
import { ArrowRightLeft, Check, Loader2, Undo2, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { confirmTransfer, dismissTransfer, removeTransfer } from "@/app/actions/transfers";
import { findTransferCandidates, TRANSFER_MAX_DAYS } from "@/lib/transfers";
import { PageHeader } from "@/components/shared/page-header";
import { PageLoading } from "@/components/shared/page-loading";
import { SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/hooks/use-format";
import type { Expense, Income } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Internal transfers (phase 2): pairs detected between the user's own
// accounts are proposed here. Confirmed pairs stay in the income / expense
// lists but no longer count in any total; nothing is ever deleted.
// ─────────────────────────────────────────────────────────────────────────────

function Leg({ date, label, sign, amount }: { date: string; label: string; sign: "+" | "-"; amount: string }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm font-medium" title={label}>{label}</p>
      <p className="text-xs text-muted-foreground">
        {date} · <span className={sign === "+" ? "text-income" : "text-expense"}>{amount}</span>
      </p>
    </div>
  );
}

export default function TransfersPage() {
  const hydrated = useFinanceStore((s) => s.hydrated);
  const expenses = useFinanceStore((s) => s.expenses);
  const incomes = useFinanceStore((s) => s.incomes);
  const transfers = useFinanceStore((s) => s.transfers);
  const addTransfer = useFinanceStore((s) => s.addTransfer);
  const removeTransferCache = useFinanceStore((s) => s.removeTransfer);
  const t = useTranslations("transfers");
  const tc = useTranslations("common");
  const fmt = useFormat();

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(false);

  const candidates = useMemo(
    () => findTransferCandidates(expenses, incomes, transfers),
    [expenses, incomes, transfers],
  );

  const confirmed = useMemo(() => {
    const e = new Map(expenses.map((x) => [x.id, x]));
    const i = new Map(incomes.map((x) => [x.id, x]));
    return transfers
      .filter((tr) => tr.status === "confirmed")
      .map((tr) => ({ link: tr, expense: e.get(tr.expenseId), income: i.get(tr.incomeId) }))
      .filter((x): x is { link: typeof x.link; expense: Expense; income: Income } => Boolean(x.expense && x.income))
      .sort((a, b) => b.expense.date.localeCompare(a.expense.date));
  }, [expenses, incomes, transfers]);

  async function decide(expenseId: string, incomeId: string, ok: boolean) {
    const key = `${expenseId}|${incomeId}`;
    setBusy(key);
    setError(false);
    try {
      const link = ok ? await confirmTransfer({ expenseId, incomeId }) : await dismissTransfer({ expenseId, incomeId });
      addTransfer(link);
    } catch {
      setError(true);
    } finally {
      setBusy(null);
    }
  }

  async function undo(id: string) {
    setBusy(id);
    setError(false);
    try {
      await removeTransfer(id);
      removeTransferCache(id);
    } catch {
      setError(true);
    } finally {
      setBusy(null);
    }
  }

  if (!hydrated) return <PageLoading cards={2} />;

  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      {error && <p className="mb-3 text-sm text-destructive">{tc("errorGeneric")}</p>}

      <div className="space-y-4">
        <SectionCard title={t("proposed", { count: candidates.length })}>
          <p className="mb-3 text-xs text-muted-foreground">{t("howDetected", { days: TRANSFER_MAX_DAYS })}</p>
          {candidates.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("noneProposed")}</p>
          ) : (
            <ul className="-mx-5 divide-y divide-border px-5">
              {candidates.map(({ expense, income }) => {
                const key = `${expense.id}|${income.id}`;
                return (
                  <li key={key} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <Leg date={fmt.date(expense.date)} label={expense.description} sign="-" amount={fmt.signedMoney(expense.amount, "-")} />
                      <ArrowRightLeft className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <Leg date={fmt.date(income.date)} label={income.source} sign="+" amount={fmt.signedMoney(income.amount, "+")} />
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <Button
                        size="sm"
                        className="h-8 gap-1 cursor-pointer"
                        disabled={busy !== null}
                        onClick={() => decide(expense.id, income.id, true)}
                      >
                        {busy === key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                        {t("confirm")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1 cursor-pointer"
                        disabled={busy !== null}
                        onClick={() => decide(expense.id, income.id, false)}
                      >
                        <X className="h-3.5 w-3.5" />
                        {t("dismiss")}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </SectionCard>

        <SectionCard title={t("confirmed", { count: confirmed.length })}>
          <p className="mb-3 text-xs text-muted-foreground">{t("confirmedNote")}</p>
          {confirmed.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("noneConfirmed")}</p>
          ) : (
            <ul className="-mx-5 divide-y divide-border px-5">
              {confirmed.map(({ link, expense, income }) => (
                <li key={link.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Leg date={fmt.date(expense.date)} label={expense.description} sign="-" amount={fmt.signedMoney(expense.amount, "-")} />
                    <ArrowRightLeft className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <Leg date={fmt.date(income.date)} label={income.source} sign="+" amount={fmt.signedMoney(income.amount, "+")} />
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 shrink-0 gap-1 cursor-pointer text-muted-foreground"
                    disabled={busy !== null}
                    onClick={() => undo(link.id)}
                  >
                    {busy === link.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
                    {t("unconfirm")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </>
  );
}
