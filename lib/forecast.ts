import { counted } from "@/lib/selectors";
import { daysBetween, endOfMonth } from "@/lib/dates";
import { displayName, horizonOf, isLate, keywordsOf, legacyName, MATCH_DAYS, nextMonth } from "@/lib/schedule";
import { labelHasKeyword, normalizeLabel } from "@/lib/categorize";
import type { BankAccount, Expense, Income, Occurrence, Recurring } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Account balances and forecast (phase 3). Pure functions, no I/O.
//
// Balance of an account = the balance the user entered (end of balanceDate)
// + its incomes − its paid expenses dated AFTER that day. Transactions without
// an account belong to the main account. Internal transfers DO move money
// between accounts, so they count here (they are only left out of the
// income / expense totals). Pending expenses are not debited yet: they are
// upcoming payments in the forecast.
//
// Forecast (phase 5) = today's total balance, then every expected movement
// until the END OF NEXT MONTH, never beyond, salary or not: open occurrences
// of the recurring series (late ones included, in the current month), pending
// expenses, and extra items supplied by the caller (tontine rounds), with a
// subtotal and an estimated balance for each month. It is an ESTIMATE. Occurrences
// paid by bank by hand, whose operation is not imported yet, are taken off the
// starting balance; cash payments touch neither the balance nor the totals.
// ─────────────────────────────────────────────────────────────────────────────

export function belongsTo(account: BankAccount, accountId: string | undefined): boolean {
  return accountId ? accountId === account.id : account.isMain;
}

export function accountBalance(account: BankAccount, incomes: Income[], expenses: Expense[]): number {
  let cents = Math.round(account.balance * 100);
  for (const i of incomes) {
    if (i.date > account.balanceDate && belongsTo(account, i.accountId)) cents += Math.round(i.amount * 100);
  }
  for (const e of expenses) {
    if (e.status === "Paid" && e.date > account.balanceDate && belongsTo(account, e.accountId)) {
      cents -= Math.round(e.amount * 100);
    }
  }
  return cents / 100;
}

export type ForecastItem = {
  date: string;
  label: string;
  /** Signed: negative for money going out. */
  amount: number;
  source: "occurrence" | "pending" | "tontine";
  /** Due before today and not paid. */
  late?: boolean;
  occurrenceId?: string;
  recurringId?: string;
  tontineId?: string;
  round?: number;
  /** Tontine round: who receives the pot. */
  beneficiary?: string;
  /** The full label, when `label` is a short name. */
  fullLabel?: string;
  /** Pending expense shown as an item. */
  expenseId?: string;
  /** Hidden until the 1st of its month: shown apart, counted nowhere. */
  hidden?: boolean;
  /** Balance after this item (filled by buildForecast). */
  balance?: number;
};

export type ForecastMonth = {
  month: string;
  /** Last day of the month. */
  end: string;
  items: ForecastItem[];
  subtotal: number;
  /** Estimated balance at the end of the month. */
  endBalance: number;
  toPay: number;
  toReceive: number;
  /** Items hidden until the 1st of the month (not counted). */
  hidden: ForecastItem[];
  hiddenTotal: number;
  /** The whole month is hidden. */
  wholeHidden: boolean;
};

/** What the user chose to hide; `now` is today in Paris (lib/dates parisToday). */
export type ForecastHideState = { now: string; months: string[]; keys: string[] };

/** Only an item of a month after the current one (in Paris) can be hidden: never this month, never a late item. */
export function canHide(date: string, parisNow: string): boolean {
  return date.slice(0, 7) > parisNow.slice(0, 7);
}

/** Stable key of an item, to remember it hidden: "occ:<id>", "pending:<id>", "tontine:<id>:<round|pot>". */
export function forecastItemKey(it: ForecastItem): string | null {
  if (it.occurrenceId) return `occ:${it.occurrenceId}`;
  if (it.expenseId) return `pending:${it.expenseId}`;
  if (it.tontineId) return `tontine:${it.tontineId}:${it.round ?? "pot"}`;
  return null;
}

export type Forecast = {
  today: string;
  startBalance: number;
  horizon: string;
  months: ForecastMonth[];
  items: ForecastItem[];
  endBalance: number;
  minBalance: number;
  /** First day the balance is expected below zero, if any. */
  negativeOn: string | null;
  days: number;
  perDay: number;
  /** Money really spent this month (paid expenses, and bank payments marked by hand not imported yet). */
  spent: number;
  /** Still to pay until the end of the current month (late included). */
  toPay: number;
  /** Still to receive until the end of the current month. */
  toReceive: number;
  /** Items hidden until the 1st of their month, and their signed total: not counted anywhere above. */
  hiddenCount: number;
  hiddenTotal: number;
};

/** Whether a pending expense stands for that tontine round (same amount, close date, the tontine or its beneficiary named). */
function isTontineLine(e: Expense, item: ForecastItem): boolean {
  if (item.source !== "tontine" || item.amount >= 0) return false;
  if (cents(e.amount) !== -cents(item.amount) || Math.abs(daysBetween(e.date, item.date)) > MATCH_DAYS) return false;
  const said = new Set(normalizeLabel(legacyName(e.description) ?? e.description).split(" "));
  const named = (s: string) => {
    const w = normalizeLabel(s).split(" ").filter((x) => x && x !== "tontine");
    return w.length > 0 && w.every((x) => said.has(x));
  };
  return said.has("tontine") || (item.beneficiary ? named(item.beneficiary) : false) || named(item.label);
}

const cents = (n: number) => Math.round(n * 100);

/** Bank payments marked paid by hand whose operation is not imported yet (signed: − for an expense). */
export function unimportedPayments(occurrences: Occurrence[], recurrings: Recurring[]): { date: string; amount: number; accountId?: string }[] {
  const byId = new Map(recurrings.map((r) => [r.id, r]));
  const out: { date: string; amount: number; accountId?: string }[] = [];
  for (const o of occurrences) {
    if (o.status !== "paid" || o.method !== "bank" || o.expenseId || o.incomeId) continue;
    const r = byId.get(o.recurringId);
    if (!r) continue;
    const amount = o.paidAmount ?? o.amount;
    out.push({ date: o.paidOn ?? o.dueDate, amount: r.type === "income" ? amount : -amount, accountId: r.accountId });
  }
  return out;
}

export function buildForecast(input: {
  today: string;
  accounts: BankAccount[];
  incomes: Income[];
  expenses: Expense[];
  recurrings: Recurring[];
  occurrences: Occurrence[];
  extra?: ForecastItem[];
  hide?: ForecastHideState;
}): Forecast | null {
  const { today, accounts, incomes, expenses, recurrings, occurrences } = input;
  if (accounts.length === 0) return null;
  const horizon = horizonOf(today);
  const month = today.slice(0, 7);

  let startCents = accounts.reduce((sum, a) => sum + cents(accountBalance(a, incomes, expenses)), 0);
  const unimported = unimportedPayments(occurrences, recurrings);
  for (const p of unimported) {
    const account = accounts.find((a) => belongsTo(a, p.accountId)) ?? accounts[0];
    if (p.date > account.balanceDate) startCents += cents(p.amount);
  }

  const byId = new Map(recurrings.map((r) => [r.id, r]));
  const items: ForecastItem[] = [];

  for (const o of occurrences) {
    if (o.status !== "due" || o.dueDate > horizon) continue;
    const r = byId.get(o.recurringId);
    if (!r) continue;
    const label = displayName(r.label);
    items.push({
      date: o.dueDate,
      label,
      ...(label !== r.label ? { fullLabel: r.label } : {}),
      amount: r.type === "income" ? o.amount : -o.amount,
      source: "occurrence",
      occurrenceId: o.id,
      recurringId: r.id,
      ...(isLate(o, today) ? { late: true } : {}),
    });
  }

  const extra = (input.extra ?? [])
    .filter((x) => x.date <= horizon)
    .map((x) => ({ ...x, ...(x.date < today ? { late: true } : {}) }));

  // Pending expenses entered by hand: not debited yet. One that stands for an
  // open occurrence (same keywords, close date) or a tontine round is counted once.
  const dueExpenses = items.flatMap((it) => {
    const r = it.recurringId ? byId.get(it.recurringId) : undefined;
    return r && r.type === "expense" ? [{ date: it.date, keywords: keywordsOf(r) }] : [];
  });
  for (const e of expenses) {
    if (e.status !== "Pending" || e.transferId || e.date > horizon) continue;
    if (dueExpenses.some((d) => Math.abs(daysBetween(d.date, e.date)) <= MATCH_DAYS && d.keywords.some((k) => labelHasKeyword(e.description, k)))) continue;
    if (extra.some((x) => isTontineLine(e, x))) continue;
    items.push({ date: e.date, label: e.description, amount: -e.amount, source: "pending", expenseId: e.id, ...(e.date < today ? { late: true } : {}) });
  }
  items.push(...extra);

  items.sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount || a.label.localeCompare(b.label));

  // This month (late items included) and the next one, even when empty.
  const months: ForecastMonth[] = [month, nextMonth(month)].map((m) => ({
    month: m, end: endOfMonth(`${m}-01`), items: [], subtotal: 0, endBalance: 0, toPay: 0, toReceive: 0,
    hidden: [], hiddenTotal: 0, wholeHidden: false,
  }));
  // Hidden until the 1st of their month in Paris: computed now, so they come
  // back by themselves. Never the current month, never a late item.
  const hide = input.hide;
  const hiddenMonths = new Set(hide?.months ?? []);
  const hiddenKeys = new Set(hide?.keys ?? []);
  const isHidden = (it: ForecastItem, m: string) => {
    if (!hide || it.late || !canHide(it.date, hide.now) || m <= month) return false;
    const key = forecastItemKey(it);
    return hiddenMonths.has(m) || (key !== null && hiddenKeys.has(key));
  };
  let hiddenCount = 0;
  let hiddenCents = 0;
  let running = startCents;
  let minCents = startCents;
  let negativeOn: string | null = startCents < 0 ? today : null;
  for (const m of months) {
    let sub = 0, pay = 0, receive = 0;
    let hid = 0;
    for (const it of items) {
      const key = it.date.slice(0, 7) < month ? month : it.date.slice(0, 7);
      if (key !== m.month) continue;
      const c = cents(it.amount);
      if (isHidden(it, m.month)) {
        it.hidden = true;
        m.hidden.push(it);
        hid += c;
        hiddenCount++;
        hiddenCents += c;
        continue;
      }
      running += c;
      sub += c;
      it.balance = running / 100;
      if (c < 0) pay -= c;
      else receive += c;
      if (running < minCents) minCents = running;
      if (running < 0 && !negativeOn) negativeOn = it.date < today ? today : it.date;
      m.items.push(it);
    }
    m.subtotal = sub / 100;
    m.endBalance = running / 100;
    m.toPay = pay / 100;
    m.toReceive = receive / 100;
    m.hiddenTotal = hid / 100;
    m.wholeHidden = Boolean(hide) && m.month > month && hiddenMonths.has(m.month) && canHide(`${m.month}-01`, hide!.now);
  }

  let spentCents = counted(expenses)
    .filter((e) => e.date.slice(0, 7) === month)
    .reduce((s, e) => s + cents(e.amount), 0);
  for (const p of unimported) if (p.amount < 0 && p.date.slice(0, 7) === month) spentCents -= cents(p.amount);

  // Per day: what is left until the end of the CURRENT month.
  const current = months[0];
  const days = Math.max(1, daysBetween(today, current.end) + 1);
  const endBalance = running / 100;
  const perDayBase = current.endBalance;
  return {
    today,
    startBalance: startCents / 100,
    horizon,
    months,
    items,
    endBalance,
    minBalance: minCents / 100,
    negativeOn,
    days,
    perDay: perDayBase > 0 ? Math.floor((perDayBase / days) * 100) / 100 : 0,
    spent: spentCents / 100,
    toPay: current.toPay,
    toReceive: current.toReceive,
    hiddenCount,
    hiddenTotal: hiddenCents / 100,
  };
}
