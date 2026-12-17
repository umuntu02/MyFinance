import { counted } from "@/lib/selectors";
import { daysBetween, endOfMonth } from "@/lib/dates";
import { isLate, keywordsOf, MATCH_DAYS } from "@/lib/schedule";
import { labelHasKeyword } from "@/lib/categorize";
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
// until the END OF THE MONTH, never beyond, salary or not: open occurrences of
// the recurring series (late ones included), pending expenses, and extra items
// supplied by the caller (tontine rounds). It is an ESTIMATE. Occurrences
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
  /** Balance after this item (filled by buildForecast). */
  balance?: number;
};

export type ForecastMonth = { month: string; items: ForecastItem[]; subtotal: number };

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
  /** Still to pay until the end of the month (late included). */
  toPay: number;
  /** Still to receive until the end of the month. */
  toReceive: number;
};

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
}): Forecast | null {
  const { today, accounts, incomes, expenses, recurrings, occurrences } = input;
  if (accounts.length === 0) return null;
  const horizon = endOfMonth(today);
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
    items.push({
      date: o.dueDate,
      label: r.label,
      amount: r.type === "income" ? o.amount : -o.amount,
      source: "occurrence",
      occurrenceId: o.id,
      recurringId: r.id,
      ...(isLate(o, today) ? { late: true } : {}),
    });
  }

  // Pending expenses entered by hand: not debited yet. One that stands for an
  // open occurrence (same keywords, close date) is counted once.
  const dueExpenses = items.flatMap((it) => {
    const r = it.recurringId ? byId.get(it.recurringId) : undefined;
    return r && r.type === "expense" ? [{ date: it.date, keywords: keywordsOf(r) }] : [];
  });
  for (const e of expenses) {
    if (e.status !== "Pending" || e.transferId || e.date > horizon) continue;
    if (dueExpenses.some((d) => Math.abs(daysBetween(d.date, e.date)) <= MATCH_DAYS && d.keywords.some((k) => labelHasKeyword(e.description, k)))) continue;
    items.push({ date: e.date, label: e.description, amount: -e.amount, source: "pending", ...(e.date < today ? { late: true } : {}) });
  }

  for (const x of input.extra ?? []) {
    if (x.date <= horizon) items.push({ ...x, ...(x.date < today ? { late: true } : {}) });
  }

  items.sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount || a.label.localeCompare(b.label));

  let running = startCents;
  let minCents = startCents;
  let negativeOn: string | null = startCents < 0 ? today : null;
  let toPay = 0;
  let toReceive = 0;
  const months: ForecastMonth[] = [];
  for (const it of items) {
    const c = cents(it.amount);
    running += c;
    it.balance = running / 100;
    if (c < 0) toPay -= c;
    else toReceive += c;
    if (running < minCents) minCents = running;
    if (running < 0 && !negativeOn) negativeOn = it.date < today ? today : it.date;
    const key = it.date.slice(0, 7);
    let m = months[months.length - 1];
    if (!m || m.month !== key) months.push((m = { month: key, items: [], subtotal: 0 }));
    m.items.push(it);
    m.subtotal = (cents(m.subtotal) + c) / 100;
  }

  let spentCents = counted(expenses)
    .filter((e) => e.date.slice(0, 7) === month)
    .reduce((s, e) => s + cents(e.amount), 0);
  for (const p of unimported) if (p.amount < 0 && p.date.slice(0, 7) === month) spentCents -= cents(p.amount);

  const days = Math.max(1, daysBetween(today, horizon) + 1);
  const endBalance = running / 100;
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
    perDay: endBalance > 0 ? Math.floor((endBalance / days) * 100) / 100 : 0,
    spent: spentCents / 100,
    toPay: toPay / 100,
    toReceive: toReceive / 100,
  };
}
