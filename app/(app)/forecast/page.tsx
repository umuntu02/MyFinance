"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { AlertTriangle, CalendarClock, Check, Info, Loader2, Receipt, Wallet, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { decideRecurring } from "@/app/actions/recurring";
import { loadSnapshot } from "@/app/actions/schedule";
import { buildForecast } from "@/lib/forecast";
import { findRecurringCandidates, type RecurringCandidate } from "@/lib/recurring";
import { addDays, localToday, parisToday } from "@/lib/dates";
import { displayName, horizonOf, nextMonth } from "@/lib/schedule";
import { tontineForecastItems } from "@/lib/tontine";
import { PageHeader } from "@/components/shared/page-header";
import { PageLoading } from "@/components/shared/page-loading";
import { SectionCard } from "@/components/shared/section-card";
import { StatCard } from "@/components/shared/stat-card";
import { Button } from "@/components/ui/button";
import { ConversionCard } from "@/components/forecast/conversion-card";
import { ScheduleSection } from "@/components/forecast/schedule-section";
import { SeriesSection } from "@/components/forecast/series-section";
import { SuggestionsCard } from "@/components/forecast/suggestions-card";
import { StatusBadge, type Run } from "@/components/forecast/shared";
import { useFormat } from "@/hooks/use-format";
import { useCategoryLabel } from "@/hooks/use-category-label";

// ─────────────────────────────────────────────────────────────────────────────
// Forecast (phase 5): balance until the END OF NEXT MONTH — an ESTIMATE, said
// as such on screen. Open occurrences of the recurring charges and incomes
// (late ones stay visible), pending expenses and tontine rounds, by date,
// grouped by month, with the balance after each. "Déjà dépensé" (real
// spending) and "Reste à payer" are shown apart. Recurring series detected in
// the history are proposed here, never activated without confirmation.
// Phase 5.2: items of next month can be hidden until its 1st in Paris (one by
// one, the whole month, or always by an account setting); hidden items are
// left out of every total and the amount left out is always shown.
// ─────────────────────────────────────────────────────────────────────────────

export default function ForecastPage() {
  const hydrated = useFinanceStore((s) => s.hydrated);
  const accounts = useFinanceStore((s) => s.bankAccounts);
  const incomes = useFinanceStore((s) => s.incomes);
  const expenses = useFinanceStore((s) => s.expenses);
  const recurrings = useFinanceStore((s) => s.recurrings);
  const occurrences = useFinanceStore((s) => s.occurrences);
  const tontines = useFinanceStore((s) => s.tontines);
  const forecastHides = useFinanceStore((s) => s.forecastHides);
  const hideNext = useFinanceStore((s) => s.prefs.hideNextMonth ?? false);
  const hydrate = useFinanceStore((s) => s.hydrate);
  const t = useTranslations("forecast");
  const tc = useTranslations("common");
  const fmt = useFormat();
  const catLabel = useCategoryLabel();

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const today = useMemo(() => localToday(), []);
  // Hidden items come back on the 1st of their month in Paris: worked out
  // here, at display time, from today's date in Paris (no scheduled task).
  const parisNow = parisToday();
  // "Afficher" on a month hidden by the account setting: shown for this visit only.
  const [peek, setPeek] = useState(false);
  const hide = useMemo(() => {
    const next = nextMonth(today.slice(0, 7));
    return {
      now: parisNow,
      months: [...forecastHides.filter((h) => h.key === "").map((h) => h.month), ...(hideNext && !peek ? [next] : [])],
      keys: forecastHides.filter((h) => h.key !== "").map((h) => h.key),
    };
  }, [parisNow, today, forecastHides, hideNext, peek]);
  const forecast = useMemo(
    () =>
      buildForecast({
        today, accounts, incomes, expenses, recurrings, occurrences,
        // Tontine rounds and pot, from the Tontines page (until the end of next month).
        extra: tontineForecastItems(tontines, today, addDays(horizonOf(today), 1)),
        hide,
      }),
    [today, accounts, incomes, expenses, recurrings, occurrences, tontines, hide],
  );
  const candidates = useMemo(
    () => findRecurringCandidates(incomes, expenses, recurrings, today),
    [incomes, expenses, recurrings, today],
  );

  const run: Run = useCallback(async (key, action) => {
    setBusy(key);
    setError(null);
    try {
      const snapshot = await action();
      if (snapshot) hydrate(snapshot);
      return true;
    } catch (e) {
      setError(e instanceof Error && e.message.includes("STALE") ? t("convStale") : tc("errorGeneric"));
      return false;
    } finally {
      setBusy(null);
    }
  }, [hydrate, t, tc]);

  async function decide(c: RecurringCandidate, ok: boolean) {
    const { count: _count, ...series } = c;
    void _count;
    await run(`${c.type}|${c.signature}`, async () => {
      // Confirmed under its short name ("Hostinger"); the bank label stays in its keywords.
      await decideRecurring({ ...series, label: displayName(series.label) }, ok ? "confirmed" : "dismissed");
      return loadSnapshot();
    });
  }

  if (!hydrated) return <PageLoading cards={4} />;

  const freq = (f: "weekly" | "monthly") => t(f === "weekly" ? "weekly" : "monthly");

  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <div className="mb-4 flex items-start gap-2 rounded-xl border border-brand-gold/40 bg-brand-gold/10 px-4 py-3 text-sm">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-gold" />
        <p>
          <span className="font-semibold">{t("estimate")}</span> {t("estimateNote")}
        </p>
      </div>

      {error && <p role="alert" className="mb-3 text-sm text-destructive">{error}</p>}

      <ConversionCard run={run} busy={busy} />

      {!forecast ? (
        <SectionCard title={t("noAccountTitle")} className="mb-4">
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
              label={t("spent")}
              value={fmt.money(forecast.spent)}
              icon={Receipt}
              iconClassName="bg-muted text-muted-foreground"
              badge={{ text: t("spentHint") }}
            />
            <StatCard
              label={t("toPay")}
              value={fmt.money(forecast.toPay)}
              icon={CalendarClock}
              iconClassName="bg-expense/10 text-expense"
              badge={{ text: forecast.toReceive > 0 ? t("toReceive", { amount: fmt.money(forecast.toReceive) }) : t("untilDate", { date: fmt.dateShort(forecast.months[0].end) }) }}
            />
            <StatCard
              label={t("endBalance", { date: fmt.dateShort(forecast.months[0].end) })}
              value={fmt.money(forecast.months[0].endBalance)}
              icon={Wallet}
              iconClassName={forecast.months[0].endBalance < 0 ? "bg-expense/10 text-expense" : "bg-income/10 text-income"}
              badge={{
                text: t("perDayBadge", { amount: fmt.money(forecast.perDay), count: forecast.days }),
                variant: forecast.months[0].endBalance < 0 ? "negative" : "neutral",
              }}
            />
          </div>

          <SuggestionsCard run={run} busy={busy} />
          <ScheduleSection forecast={forecast} today={today} parisNow={parisNow} peek={peek} setPeek={setPeek} run={run} busy={busy} />
        </>
      )}

      <SeriesSection today={today} run={run} busy={busy} />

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
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-medium" title={c.label}>{displayName(c.label)}</p>
                      {c.type === "income" && <StatusBadge kind="paid">{t("income")}</StatusBadge>}
                      {c.variableAmount && <StatusBadge kind="neutral">{t("variable")}</StatusBadge>}
                    </div>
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
    </>
  );
}
