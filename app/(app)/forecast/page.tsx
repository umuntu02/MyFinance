"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarClock, Check, Info, Loader2, Repeat, Undo2, Wallet, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { decideRecurring, removeRecurring } from "@/app/actions/recurring";
import { buildForecast } from "@/lib/forecast";
import { findRecurringCandidates, type RecurringCandidate } from "@/lib/recurring";
import { addDays, localToday } from "@/lib/dates";
import { tontineForecastItems } from "@/lib/tontine";
import { PageHeader } from "@/components/shared/page-header";
import { PageLoading } from "@/components/shared/page-loading";
import { SectionCard } from "@/components/shared/section-card";
import { StatCard } from "@/components/shared/stat-card";
import { Button } from "@/components/ui/button";
import { useFormat } from "@/hooks/use-format";
import { useCategoryLabel } from "@/hooks/use-category-label";
import type { ForecastItem } from "@/lib/forecast";

// ─────────────────────────────────────────────────────────────────────────────
// Forecast (phase 3): balance until the next salary — an ESTIMATE, said as
// such on screen. It only uses recurring payments the user confirmed, pending
// expenses and the balances entered on /accounts. Recurring series detected
// in the history are proposed here, to confirm or dismiss.
// ─────────────────────────────────────────────────────────────────────────────

export default function ForecastPage() {
  const hydrated = useFinanceStore((s) => s.hydrated);
  const accounts = useFinanceStore((s) => s.bankAccounts);
  const incomes = useFinanceStore((s) => s.incomes);
  const expenses = useFinanceStore((s) => s.expenses);
  const recurrings = useFinanceStore((s) => s.recurrings);
  const tontines = useFinanceStore((s) => s.tontines);
  const upsertRecurring = useFinanceStore((s) => s.upsertRecurring);
  const t = useTranslations("forecast");
  const tc = useTranslations("common");
  const tt = useTranslations("tontines");
  const fmt = useFormat();
  const catLabel = useCategoryLabel();

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState(false);

  const today = useMemo(() => localToday(), []);
  const forecast = useMemo(
    () =>
      buildForecast({
        today, accounts, incomes, expenses, recurrings,
        // Phase 4: unpaid tontine rounds and the pot to come (cut at the horizon).
        extra: tontineForecastItems(tontines, today, addDays(today, 400)),
      }),
    [today, accounts, incomes, expenses, recurrings, tontines],
  );
  const candidates = useMemo(
    () => findRecurringCandidates(incomes, expenses, recurrings, today),
    [incomes, expenses, recurrings, today],
  );
  const confirmed = useMemo(
    () => recurrings.filter((r) => r.status === "confirmed").sort((a, b) => b.amount - a.amount),
    [recurrings],
  );

  async function decide(c: RecurringCandidate, ok: boolean) {
    const key = `${c.type}|${c.signature}`;
    setBusy(key);
    setError(false);
    try {
      const { count: _count, ...series } = c;
      void _count;
      upsertRecurring(await decideRecurring(series, ok ? "confirmed" : "dismissed"));
    } catch {
      setError(true);
    } finally {
      setBusy(null);
    }
  }

  async function forget(id: string) {
    setBusy(id);
    setError(false);
    try {
      await removeRecurring(id);
      useFinanceStore.setState((s) => ({ recurrings: s.recurrings.filter((r) => r.id !== id) }));
    } catch {
      setError(true);
    } finally {
      setBusy(null);
    }
  }

  if (!hydrated) return <PageLoading cards={3} />;

  const freq = (f: "weekly" | "monthly") => t(f === "weekly" ? "weekly" : "monthly");
  const sourceLabel = (it: ForecastItem) =>
    it.source === "tontine"
      ? it.late ? `${t("tontine")} · ${tt("roundLate")}` : t("tontine")
      : it.late ? t("late") : it.source === "pending" ? t("pending") : t("recurring");

  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <div className="mb-4 flex items-start gap-2 rounded-xl border border-brand-gold/40 bg-brand-gold/10 px-4 py-3 text-sm">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-gold" />
        <p>
          <span className="font-semibold">{t("estimate")}</span> {t("estimateNote")}
        </p>
      </div>

      {error && <p className="mb-3 text-sm text-destructive">{tc("errorGeneric")}</p>}

      {!forecast ? (
        <SectionCard title={t("noAccountTitle")}>
          <p className="text-sm text-muted-foreground">{t("noAccount")}</p>
          <Button asChild size="sm" className="mt-3 cursor-pointer">
            <Link href="/accounts">{t("goAccounts")}</Link>
          </Button>
        </SectionCard>
      ) : (
        <>
          {forecast.negativeOn && (
            <div role="alert" className="mb-4 flex items-start gap-2 rounded-xl border border-expense/40 bg-expense/10 px-4 py-3 text-sm text-expense">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{t("negativeAlert", { date: fmt.date(forecast.negativeOn), amount: fmt.money(forecast.minBalance) })}</p>
            </div>
          )}

          <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard label={t("currentBalance")} value={fmt.money(forecast.startBalance)} icon={Wallet} iconClassName="bg-primary/10 text-primary" />
            <StatCard
              label={forecast.horizonKind === "salary" ? t("untilSalary") : t("untilMonthEnd")}
              value={fmt.date(forecast.horizon)}
              icon={CalendarClock}
              iconClassName="bg-muted text-muted-foreground"
              badge={{ text: t("daysLeft", { count: forecast.days }) }}
            />
            <StatCard
              label={t("endBalance")}
              value={fmt.money(forecast.endBalance)}
              icon={Wallet}
              iconClassName={forecast.endBalance < 0 ? "bg-expense/10 text-expense" : "bg-income/10 text-income"}
              badge={{ text: t("estimate"), variant: forecast.endBalance < 0 ? "negative" : "neutral" }}
            />
            <StatCard
              label={t("perDay")}
              value={fmt.money(forecast.perDay)}
              icon={Wallet}
              iconClassName={forecast.perDay > 0 ? "bg-income/10 text-income" : "bg-expense/10 text-expense"}
              badge={{ text: t("perDayHint", { days: forecast.days }) }}
            />
          </div>

          <SectionCard title={t("upcoming", { count: forecast.items.length })} className="mb-4">
            {forecast.horizonKind === "monthEnd" && <p className="mb-3 text-xs text-muted-foreground">{t("noSalary")}</p>}
            {forecast.items.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t("noUpcoming")}</p>
            ) : (
              <ul className="-mx-5 divide-y divide-border px-5">
                {forecast.items.map((it, i) => (
                  <li key={`${it.date}-${it.label}-${i}`} className="flex items-center gap-3 py-2.5">
                    <span className="w-24 shrink-0 text-xs text-muted-foreground">{fmt.dateShort(it.date)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm" title={it.label}>{it.label}</p>
                      <p className={`text-xs ${it.late ? "text-brand-gold" : "text-muted-foreground"}`}>{sourceLabel(it)}</p>
                    </div>
                    <span className={`shrink-0 text-sm font-medium tabular-nums ${it.amount < 0 ? "text-expense" : "text-income"}`}>
                      {fmt.signedMoney(it.amount, it.amount < 0 ? "-" : "+")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SectionCard title={t("proposed", { count: candidates.length })}>
          <p className="mb-3 text-xs text-muted-foreground">{t("howDetected")}</p>
          {candidates.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("noneProposed")}</p>
          ) : (
            <ul className="-mx-5 divide-y divide-border px-5">
              {candidates.map((c) => {
                const key = `${c.type}|${c.signature}`;
                return (
                  <li key={key} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium" title={c.label}>{c.label}</p>
                      <p className="text-xs text-muted-foreground">
                        <span className={c.type === "income" ? "text-income" : "text-expense"}>
                          {fmt.signedMoney(c.amount, c.type === "income" ? "+" : "-")}
                        </span>{" "}
                        · {freq(c.frequency)} · {catLabel(c.category)} · {t("seen", { count: c.count, date: fmt.date(c.lastDate) })}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <Button size="sm" className="h-8 gap-1 cursor-pointer" disabled={busy !== null} onClick={() => decide(c, true)}>
                        {busy === key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                        {t("confirm")}
                      </Button>
                      <Button size="sm" variant="outline" className="h-8 gap-1 cursor-pointer" disabled={busy !== null} onClick={() => decide(c, false)}>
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

        <SectionCard title={t("confirmedTitle", { count: confirmed.length })}>
          {confirmed.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("noneConfirmed")}</p>
          ) : (
            <ul className="-mx-5 divide-y divide-border px-5">
              {confirmed.map((r) => (
                <li key={r.id} className="flex items-center gap-3 py-3">
                  <Repeat className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium" title={r.label}>{r.label}</p>
                    <p className="text-xs text-muted-foreground">
                      <span className={r.type === "income" ? "text-income" : "text-expense"}>
                        {fmt.signedMoney(r.amount, r.type === "income" ? "+" : "-")}
                      </span>{" "}
                      · {freq(r.frequency)} · {catLabel(r.category)}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 shrink-0 gap-1 cursor-pointer text-muted-foreground"
                    disabled={busy !== null}
                    onClick={() => forget(r.id)}
                  >
                    {busy === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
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
