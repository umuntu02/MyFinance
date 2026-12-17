import { signatureFor } from "@/lib/categorize";
import { addDays, daysBetween, endOfMonth } from "@/lib/dates";
import { lastSeen, occurrencesAfter } from "@/lib/recurring";
import type { BankAccount, Expense, Income, Recurring } from "@/types";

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
// Forecast = today's total balance, then every expected movement until the
// next salary (or the end of the month when no salary is confirmed): confirmed
// recurring payments and incomes, pending expenses, and extra items supplied
// by the caller (tontine contributions, phase 4). It is an ESTIMATE.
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
  source: "recurring" | "pending" | "tontine";
  /** Expected before today but not seen in the history yet. */
  late?: boolean;
};

export type Forecast = {
  today: string;
  startBalance: number;
  horizon: string;
  horizonKind: "salary" | "monthEnd";
  salaryLabel?: string;
  items: ForecastItem[];
  endBalance: number;
  minBalance: number;
  /** First day the balance is expected below zero, if any. */
  negativeOn: string | null;
  days: number;
  perDay: number;
};

const SALARY_CATEGORY = "Salary";
const PENDING_MATCH_DAYS = 7;

/** The salary that bounds the forecast: a confirmed recurring income, "Salary" first, then the largest. */
export function pickSalary(recurrings: Recurring[]): Recurring | null {
  const incomes = recurrings.filter((r) => r.status === "confirmed" && r.type === "income");
  if (incomes.length === 0) return null;
  return [...incomes].sort(
    (a, b) => Number(b.category === SALARY_CATEGORY) - Number(a.category === SALARY_CATEGORY) || b.amount - a.amount,
  )[0];
}

export function buildForecast(input: {
  today: string;
  accounts: BankAccount[];
  incomes: Income[];
  expenses: Expense[];
  recurrings: Recurring[];
  extra?: ForecastItem[];
}): Forecast | null {
  const { today, accounts, incomes, expenses } = input;
  if (accounts.length === 0) return null;

  const startCents = accounts.reduce((sum, a) => sum + Math.round(accountBalance(a, incomes, expenses) * 100), 0);
  const confirmed = input.recurrings.filter((r) => r.status === "confirmed");

  // Horizon: next salary strictly after today.
  const salary = pickSalary(confirmed);
  let horizon = endOfMonth(today) === today ? endOfMonth(addDays(today, 1)) : endOfMonth(today);
  let horizonKind: Forecast["horizonKind"] = "monthEnd";
  if (salary) {
    const next = occurrencesAfter(salary, lastSeen(salary, incomes, expenses), addDays(today, 400)).find((d) => d > today);
    if (next) {
      horizon = next;
      horizonKind = "salary";
    }
  }

  const items: ForecastItem[] = [];

  // Pending expenses: not debited yet.
  const pending = expenses.filter((e) => e.status === "Pending" && !e.transferId);
  for (const e of pending) {
    if (e.date >= horizon) continue;
    items.push({ date: e.date > today ? e.date : today, label: e.description, amount: -e.amount, source: "pending" });
  }

  for (const r of confirmed) {
    if (salary && r.id === salary.id) continue;
    const seen = lastSeen(r, incomes, expenses);
    const sign = r.type === "income" ? 1 : -1;
    for (const date of occurrencesAfter(r, seen, addDays(horizon, -1))) {
      // Already entered as a pending expense around that date: counted once.
      if (r.type === "expense" && pending.some((p) => signatureFor(p.description) === r.signature
        && Math.abs(daysBetween(p.date, date)) <= PENDING_MATCH_DAYS)) continue;
      if (date > today) {
        items.push({ date, label: r.label, amount: sign * r.amount, source: "recurring" });
      } else if (r.type === "expense" && daysBetween(date, today) < 30) {
        // Expected but not in the history yet (or not imported): count it now.
        items.push({ date: today, label: r.label, amount: -r.amount, source: "recurring", late: true });
      }
    }
  }

  for (const x of input.extra ?? []) {
    if (x.date < horizon) items.push({ ...x, date: x.date > today ? x.date : today });
  }

  items.sort((a, b) => a.date.localeCompare(b.date) || a.amount - b.amount);

  let running = startCents;
  let minCents = startCents;
  let negativeOn: string | null = startCents < 0 ? today : null;
  for (const it of items) {
    running += Math.round(it.amount * 100);
    if (running < minCents) minCents = running;
    if (running < 0 && !negativeOn) negativeOn = it.date;
  }

  const days = Math.max(1, daysBetween(today, horizon));
  const endBalance = running / 100;
  return {
    today,
    startBalance: startCents / 100,
    horizon,
    horizonKind,
    salaryLabel: horizonKind === "salary" ? salary?.label : undefined,
    items,
    endBalance,
    minBalance: minCents / 100,
    negativeOn,
    days,
    perDay: endBalance > 0 ? Math.floor((endBalance / days) * 100) / 100 : 0,
  };
}
