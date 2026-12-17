"use client";

import { useMemo, useState } from "react";
import { Check, ChevronDown, Eye, EyeOff, Loader2, RotateCcw, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { cancelOccurrence, markOccurrencePaid, reopenOccurrence } from "@/app/actions/schedule";
import { hideForecast, setHideNextMonth, showForecast } from "@/app/actions/forecast-hide";
import { setPotReceived, setRoundPaid } from "@/app/actions/tontines";
import { cycleOf, isMyRound, potAmount, roundDate } from "@/lib/tontine";
import { displayName } from "@/lib/schedule";
import { canHide, forecastItemKey, type Forecast, type ForecastItem, type ForecastMonth } from "@/lib/forecast";
import { SectionCard } from "@/components/shared/section-card";
import { AddEditDialog } from "@/components/shared/add-edit-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useFormat } from "@/hooks/use-format";
import type { Occurrence } from "@/types";
import { Field, SELECT_CLASS, StatusBadge, type Run } from "./shared";

// Phase 5: the forecast's movements until the end of next month, by date and
// grouped by month (subtotal, balance after each), then what was already
// paid this month ("Déjà passés"). Every action can be undone from here.
// Phase 5.2: items of next month can be hidden until its 1st (one item or the
// whole month, or always by the account setting). Hidden items are counted
// nowhere, and how much is left out is always said.

const upperFirst = (x: string) => x.charAt(0).toLocaleUpperCase() + x.slice(1);

type PayTarget = { occurrence: Occurrence; label: string; income: boolean };

type Props = {
  forecast: Forecast;
  today: string;
  /** Today in Paris: hiding ends on the 1st of the month there. */
  parisNow: string;
  /** Next month shown for this visit although the account setting hides it. */
  peek: boolean;
  setPeek: (v: boolean) => void;
  run: Run;
  busy: string | null;
};

export function ScheduleSection({ forecast, today, parisNow, peek, setPeek, run, busy }: Props) {
  const recurrings = useFinanceStore((s) => s.recurrings);
  const occurrences = useFinanceStore((s) => s.occurrences);
  const tontines = useFinanceStore((s) => s.tontines);
  const expenses = useFinanceStore((s) => s.expenses);
  const incomes = useFinanceStore((s) => s.incomes);
  const upsertTontine = useFinanceStore((s) => s.upsertTontine);
  const forecastHides = useFinanceStore((s) => s.forecastHides);
  const hideNext = useFinanceStore((s) => s.prefs.hideNextMonth ?? false);
  const t = useTranslations("forecast");
  const tc = useTranslations("common");
  const fmt = useFormat();

  const [pay, setPay] = useState<PayTarget | null>(null);
  const [payForm, setPayForm] = useState({ amount: "", date: today, method: "bank" as "bank" | "cash" });
  const [openHidden, setOpenHidden] = useState<Record<string, boolean>>({});

  const byId = useMemo(() => new Map(recurrings.map((r) => [r.id, r])), [recurrings]);
  const occById = useMemo(() => new Map(occurrences.map((o) => [o.id, o])), [occurrences]);
  const month = today.slice(0, 7);

  // Already passed this month: paid or cancelled occurrences, paid tontine rounds.
  const past = useMemo(() => {
    const rows: { key: string; date: string; label: string; full?: string; amount: number; kind: "paid" | "cancelled"; cash?: boolean; note?: string; undo: () => Promise<unknown> }[] = [];
    const opLabel = (o: Occurrence) =>
      o.expenseId ? expenses.find((e) => e.id === o.expenseId)?.description : o.incomeId ? incomes.find((i) => i.id === o.incomeId)?.source : undefined;
    for (const o of occurrences) {
      const r = byId.get(o.recurringId);
      if (!r || o.status === "due") continue;
      const date = o.status === "paid" ? (o.paidOn ?? o.dueDate) : o.dueDate;
      if (date.slice(0, 7) !== month) continue;
      const sign = r.type === "income" ? 1 : -1;
      const linked = opLabel(o);
      rows.push({
        key: o.id, date, label: displayName(r.label), full: r.label, amount: sign * (o.status === "paid" ? (o.paidAmount ?? o.amount) : o.amount),
        kind: o.status === "paid" ? "paid" : "cancelled", cash: o.method === "cash",
        note: o.status !== "paid" ? undefined : linked ? t("linkedOp", { label: linked }) : o.method === "bank" ? t("notImported") : undefined,
        undo: () => run(o.id, () => reopenOccurrence(o.id)),
      });
    }
    for (const tn of tontines) {
      const n = tn.participants.length;
      if (n < 2) continue;
      const pot = potAmount(tn);
      const paid = new Set(tn.paidRounds);
      const received = new Set(tn.receivedCycles);
      for (let round = 1; round <= (tn.repeat ? 5000 : n); round++) {
        const date = roundDate(tn, round);
        if (date.slice(0, 7) > month) break;
        if (date.slice(0, 7) !== month) continue;
        if (isMyRound(tn, round)) {
          const cycle = cycleOf(tn, round);
          if (!received.has(cycle)) continue;
          rows.push({
            key: `${tn.id}-pot-${cycle}`, date, label: tn.name, amount: pot, kind: "paid", note: t("tontine"),
            undo: () => run(`${tn.id}-pot-${cycle}`, async () => { upsertTontine(await setPotReceived(tn.id, false, cycle)); }),
          });
        } else if (paid.has(round)) {
          rows.push({
            key: `${tn.id}-${round}`, date, label: tn.name, amount: -tn.contribution, kind: "paid", note: t("tontine"),
            undo: () => run(`${tn.id}-${round}`, async () => { upsertTontine(await setRoundPaid(tn.id, round, false)); }),
          });
        }
      }
    }
    return rows.sort((a, b) => a.date.localeCompare(b.date));
  }, [occurrences, byId, tontines, expenses, incomes, month, run, t, upsertTontine]);

  function openPay(it: ForecastItem) {
    const o = it.occurrenceId ? occById.get(it.occurrenceId) : undefined;
    if (!o) return;
    setPay({ occurrence: o, label: it.label, income: it.amount > 0 });
    setPayForm({ amount: String(o.amount), date: today, method: "bank" });
  }

  async function savePay() {
    if (!pay) return;
    const amount = Number(payForm.amount.replace(",", "."));
    if (!(amount >= 0) || !/^\d{4}-\d{2}-\d{2}$/.test(payForm.date)) return;
    const ok = await run(pay.occurrence.id, () => markOccurrencePaid(pay.occurrence.id, { method: payForm.method, amount, date: payForm.date }));
    if (ok) setPay(null);
  }

  function itemBadge(it: ForecastItem) {
    if (it.late) return <StatusBadge kind="late">{t("badgeLate")}</StatusBadge>;
    return <StatusBadge kind="toPay">{it.amount > 0 ? t("badgeToReceive") : t("badgeToPay")}</StatusBadge>;
  }

  function source(it: ForecastItem) {
    if (it.source === "tontine") {
      return it.round && it.beneficiary && it.amount < 0 ? t("tontineRound", { round: it.round, name: it.beneficiary }) : t("tontine");
    }
    if (it.source === "pending") return t("pending");
    return null;
  }

  function actions(it: ForecastItem) {
    const key = it.occurrenceId ?? (it.tontineId ? `${it.tontineId}-${it.round ?? "pot"}` : null);
    if (!key) return hideButton(it); // pending "À payer" expense: only hiding here
    const spinning = busy === key;
    if (it.source === "occurrence") {
      return (
        <>
          <Button size="sm" variant="outline" className="h-7 gap-1 px-2 cursor-pointer" disabled={busy !== null} onClick={() => openPay(it)}>
            {spinning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            {it.amount > 0 ? t("markReceived") : t("markPaid")}
          </Button>
          {hideButton(it)}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                size="sm" variant="ghost" className="h-7 px-2 cursor-pointer text-muted-foreground" disabled={busy !== null}
                aria-label={`${t("cancelOcc")} : ${it.label}`}
                onClick={() => run(key, () => cancelOccurrence(it.occurrenceId!))}
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs text-xs">
              {t("cancelOccHint")}
              {it.date.slice(0, 7) <= month && ` ${t("cancelOccRestore")}`}
            </TooltipContent>
          </Tooltip>
        </>
      );
    }
    if (it.source === "tontine" && it.tontineId) {
      const tid = it.tontineId;
      return (
        <>
        {hideButton(it)}
        <Button
          size="sm" variant="outline" className="h-7 gap-1 px-2 cursor-pointer" disabled={busy !== null}
          onClick={() => run(key, async () => {
            upsertTontine(it.round ? await setRoundPaid(tid, it.round, true) : await setPotReceived(tid, true));
          })}
        >
          {spinning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          {it.amount > 0 ? t("markReceived") : t("markPaid")}
        </Button>
        </>
      );
    }
    return hideButton(it);
  }

  // ── Hiding (phase 5.2) ──────────────────────────────────────────────────────

  /** "Masquer jusqu'au 1er janv.": only for an item of a later month, never late. */
  function hideButton(it: ForecastItem) {
    const key = forecastItemKey(it);
    if (!key || it.late || !canHide(it.date, parisNow)) return null;
    const m = it.date.slice(0, 7);
    const label = t("hideItem", { month: fmt.monthShort(m) });
    return (
      <Button
        size="sm" variant="ghost" className="h-7 gap-1 px-2 cursor-pointer text-muted-foreground" disabled={busy !== null}
        title={t("hideItemHint", { month: fmt.monthShort(m) })} aria-label={`${label} : ${it.label}`}
        onClick={() => run(`hide:${key}`, () => hideForecast(m, key))}
      >
        {busy === `hide:${key}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <EyeOff className="h-3.5 w-3.5" />}
        {label}
      </Button>
    );
  }

  const rowFor = (m: string) => forecastHides.some((h) => h.month === m && h.key === "");
  const bySetting = (m: ForecastMonth, i: number) => i === 1 && hideNext && canHide(`${m.month}-01`, parisNow);

  function hideMonth(m: ForecastMonth, i: number) {
    // Hidden by the setting and only shown for this visit: fold it back, nothing to save.
    if (bySetting(m, i) && peek) return setPeek(false);
    return run(`month:${m.month}`, () => hideForecast(m.month));
  }

  function showMonth(m: ForecastMonth, i: number) {
    if (bySetting(m, i)) setPeek(true); // the setting itself is left unchanged
    if (rowFor(m.month)) return run(`month:${m.month}`, () => showForecast(m.month));
  }

  function hiddenAmount(total: number) {
    return total > 0 ? fmt.signedMoney(total, "+") : fmt.money(-total);
  }

  return (
    <>
      <SectionCard title={t("upcoming", { date: fmt.date(forecast.horizon) })} className="mb-4">
        {forecast.items.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("noUpcoming")}</p>
        ) : (
          <div className="-mx-5 space-y-2">
            {forecast.hiddenCount > 0 && (
              <p className="mx-5 flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground" role="status">
                <EyeOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {t("hiddenNote", { count: forecast.hiddenCount, amount: fmt.money(Math.abs(forecast.hiddenTotal)) })}
              </p>
            )}
            {forecast.months.map((m, mi) => (
              <section key={m.month} aria-label={fmt.month(m.month)}>
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 bg-muted/50 px-5 py-1.5 text-xs font-medium">
                  <span className="capitalize">{fmt.month(m.month)}</span>
                  <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                    <span className="tabular-nums text-muted-foreground">
                      {t("subtotal")} {fmt.signedMoney(m.subtotal, m.subtotal < 0 ? "-" : "+")}
                      {" · "}
                      <span className={m.endBalance < 0 ? "text-expense" : "text-foreground"}>
                        {t("monthEnd", { date: fmt.dateShort(m.end), amount: fmt.money(m.endBalance) })}
                      </span>
                    </span>
                    {mi > 0 && !m.wholeHidden && canHide(`${m.month}-01`, parisNow) && (
                      <Button
                        size="sm" variant="ghost" className="h-6 gap-1 px-2 text-xs cursor-pointer text-muted-foreground" disabled={busy !== null}
                        onClick={() => hideMonth(m, mi)}
                      >
                        {busy === `month:${m.month}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <EyeOff className="h-3 w-3" />}
                        {t("hideMonth")}
                      </Button>
                    )}
                  </span>
                </div>
                {m.wholeHidden ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
                    <p className="text-sm text-muted-foreground">
                      {t("monthHidden", { month: upperFirst(fmt.month(m.month)), count: m.hidden.length, amount: hiddenAmount(m.hiddenTotal) })}
                    </p>
                    <Button size="sm" variant="outline" className="h-7 gap-1 px-2 cursor-pointer" disabled={busy !== null} onClick={() => showMonth(m, mi)}>
                      {busy === `month:${m.month}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                      {t("showMonth")}
                    </Button>
                  </div>
                ) : (
                  m.items.length === 0 && m.hidden.length === 0 && <p className="px-5 py-3 text-xs text-muted-foreground">{t("monthEmpty")}</p>
                )}
                {!m.wholeHidden && <ul className="divide-y divide-border px-5">
                  {m.items.map((it, i) => (
                    <li key={`${it.occurrenceId ?? it.tontineId ?? it.label}-${it.date}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5">
                      <span className={`w-12 shrink-0 text-xs sm:w-16 ${it.late ? "font-medium text-expense" : "text-muted-foreground"}`}>{fmt.dateShort(it.date)}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <p className="min-w-0 break-words text-sm sm:truncate" title={it.fullLabel ?? it.label}>{it.label}</p>
                          {itemBadge(it)}
                        </div>
                        {source(it) && <p className="text-xs text-muted-foreground">{source(it)}</p>}
                      </div>
                      <div className="w-24 shrink-0 text-right sm:w-28">
                        <p className={`text-sm font-medium tabular-nums ${it.amount < 0 ? "text-expense" : "text-income"}`}>
                          {fmt.signedMoney(it.amount, it.amount < 0 ? "-" : "+")}
                        </p>
                        <p className={`text-xs tabular-nums ${(it.balance ?? 0) < 0 ? "text-expense" : "text-muted-foreground"}`}>
                          {t("balanceAfter", { amount: fmt.money(it.balance ?? 0) })}
                        </p>
                      </div>
                      <div className="flex w-full shrink-0 flex-wrap justify-end gap-1 xl:w-auto">{actions(it)}</div>
                    </li>
                  ))}
                </ul>}
                {!m.wholeHidden && m.hidden.length > 0 && (
                  <div className="px-5 pb-1">
                    <button
                      type="button"
                      className="flex cursor-pointer items-center gap-1 py-1.5 text-xs text-muted-foreground hover:text-foreground"
                      aria-expanded={Boolean(openHidden[m.month])}
                      onClick={() => setOpenHidden((x) => ({ ...x, [m.month]: !x[m.month] }))}
                    >
                      <ChevronDown className={`h-3.5 w-3.5 transition-transform ${openHidden[m.month] ? "rotate-180" : ""}`} />
                      {openHidden[m.month] ? t("foldHidden") : t("showHidden", { count: m.hidden.length })}
                    </button>
                    {openHidden[m.month] && (
                      <ul className="divide-y divide-border border-t border-border">
                        {m.hidden.map((it, i) => {
                          const key = forecastItemKey(it)!;
                          return (
                            <li key={`${key}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-muted-foreground">
                              <span className="w-12 shrink-0 text-xs sm:w-16">{fmt.dateShort(it.date)}</span>
                              <p className="min-w-0 flex-1 break-words text-sm sm:truncate" title={it.fullLabel ?? it.label}>{it.label}</p>
                              <span className="shrink-0 text-sm tabular-nums">{fmt.signedMoney(it.amount, it.amount < 0 ? "-" : "+")}</span>
                              <Button
                                size="sm" variant="ghost" className="h-7 gap-1 px-2 cursor-pointer" disabled={busy !== null}
                                onClick={() => run(`show:${key}`, () => showForecast(m.month, key))}
                              >
                                {busy === `show:${key}` ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                                {t("unhide")}
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}
        <label className="mt-4 flex cursor-pointer items-start gap-2 border-t border-border pt-3 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 cursor-pointer accent-primary"
            checked={hideNext}
            disabled={busy !== null}
            onChange={(e) => {
              const on = e.target.checked;
              setPeek(false);
              void run("hideAlways", () => setHideNextMonth(on));
            }}
          />
          <span>
            {t("hideAlways")}
            <span className="block text-xs text-muted-foreground">{t("hideAlwaysHint")}</span>
          </span>
        </label>
      </SectionCard>

      <SectionCard title={t("pastTitle", { count: past.length })} className="mb-4">
        {past.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{t("noPast")}</p>
        ) : (
          <ul className="-mx-5 divide-y divide-border px-5">
            {past.map((p) => (
              <li key={p.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                <span className="w-12 shrink-0 text-xs text-muted-foreground sm:w-16">{fmt.dateShort(p.date)}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <p className={`min-w-0 break-words text-sm sm:truncate ${p.kind === "cancelled" ? "text-muted-foreground" : ""}`} title={p.full ?? p.label}>{p.label}</p>
                    {p.kind === "cancelled"
                      ? <StatusBadge kind="cancelled">{t("badgeCancelled")}</StatusBadge>
                      : <StatusBadge kind="paid">{p.amount > 0 ? t("badgeReceived") : t("badgePaid")}</StatusBadge>}
                    {p.cash && <StatusBadge kind="neutral">{t("badgeCash")}</StatusBadge>}
                  </div>
                  {p.note && <p className="truncate text-xs text-muted-foreground" title={p.note}>{p.note}</p>}
                </div>
                <span className={`shrink-0 text-sm tabular-nums ${p.kind === "cancelled" ? "text-muted-foreground line-through" : p.amount < 0 ? "text-expense" : "text-income"}`}>
                  {fmt.signedMoney(p.amount, p.amount < 0 ? "-" : "+")}
                </span>
                <Button size="sm" variant="ghost" className="h-7 gap-1 px-2 cursor-pointer text-muted-foreground" disabled={busy !== null} onClick={p.undo}>
                  {busy === p.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                  {p.kind === "cancelled" ? t("restore") : tc("cancel")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <AddEditDialog
        open={pay !== null}
        onOpenChange={(o) => !o && setPay(null)}
        title={pay ? t(pay.income ? "receiveTitle" : "payTitle", { label: pay.label }) : ""}
        onSave={savePay}
        saveLabel={pay?.income ? t("markReceived") : t("markPaid")}
        isSaving={busy !== null}
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label={t("payAmount")} htmlFor="pay-amount">
            <Input id="pay-amount" inputMode="decimal" value={payForm.amount} onChange={(e) => setPayForm((f) => ({ ...f, amount: e.target.value }))} />
          </Field>
          <Field label={tc("date")} htmlFor="pay-date">
            <Input id="pay-date" type="date" value={payForm.date} onChange={(e) => setPayForm((f) => ({ ...f, date: e.target.value }))} />
          </Field>
        </div>
        <Field label={t("payMethod")} htmlFor="pay-method" hint={payForm.method === "cash" ? t("methodCashHint") : t("methodBankHint")}>
          <select id="pay-method" className={SELECT_CLASS} value={payForm.method} onChange={(e) => setPayForm((f) => ({ ...f, method: e.target.value as "bank" | "cash" }))}>
            <option value="bank">{t("methodBank")}</option>
            <option value="cash">{t("methodCash")}</option>
          </select>
        </Field>
      </AddEditDialog>
    </>
  );
}
