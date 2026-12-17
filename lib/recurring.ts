import { labelHasKeyword, signatureFor } from "@/lib/categorize";
import { daysBetween } from "@/lib/dates";
import { baseSignature, keywordsOf, planConversion } from "@/lib/schedule";
import type { Expense, Income, Recurring, RecurringFrequency } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Recurring payments (phase 3).
//
// Rent, subscriptions or a salary come back with the same label (numbers
// aside), a close amount and a regular interval. Such series are only
// PROPOSED: the user confirms or dismisses each (app/actions/recurring.ts).
// Confirmed ones feed the forecast (lib/forecast.ts). A series an « À payer »
// line is about to become, or has become, is not proposed again.
//
// A series needs at least MIN_OCCURRENCES, every interval monthly (25–36 days)
// or weekly (6–8 days), and a last occurrence recent enough to still be
// running. Internal transfers and pending expenses are left out. Amounts
// within 15 % of their median make a fixed series; a MONTHLY series whose
// amounts vary more (phone bill, electricity, salary) is still proposed,
// flagged variable (phase 5). Nothing is ever confirmed automatically.
// ─────────────────────────────────────────────────────────────────────────────

export const MIN_OCCURRENCES = 3;
const LOOKBACK = 6; // only the last occurrences decide the pattern
const AMOUNT_TOLERANCE = 0.15;

const PERIOD: Record<RecurringFrequency, { min: number; max: number; days: number }> = {
  monthly: { min: 25, max: 36, days: 30 },
  weekly: { min: 6, max: 8, days: 7 },
};

export type RecurringCandidate = Pick<
  Recurring,
  "type" | "signature" | "label" | "category" | "amount" | "frequency" | "lastDate" | "variableAmount"
> & { count: number };

type Tx = { type: "income" | "expense"; date: string; label: string; category: string; amount: number };

function toTx(incomes: Income[], expenses: Expense[]): Tx[] {
  const out: Tx[] = [];
  for (const i of incomes) {
    if (!i.transferId) out.push({ type: "income", date: i.date, label: i.source, category: i.category, amount: i.amount });
  }
  for (const e of expenses) {
    if (!e.transferId && e.status === "Paid") {
      out.push({ type: "expense", date: e.date, label: e.description, category: e.category, amount: e.amount });
    }
  }
  return out;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function frequencyOf(dates: string[]): RecurringFrequency | null {
  const gaps = dates.slice(1).map((d, i) => daysBetween(dates[i], d));
  for (const f of ["monthly", "weekly"] as const) {
    if (gaps.every((g) => g >= PERIOD[f].min && g <= PERIOD[f].max)) return f;
  }
  return null;
}

/** Series found in the history that the user has not decided on yet. */
export function findRecurringCandidates(
  incomes: Income[],
  expenses: Expense[],
  decided: Recurring[],
  today: string,
): RecurringCandidate[] {
  const known = new Set(decided.map((r) => `${r.type}|${baseSignature(r.signature)}`));
  // Labels already covered by a series' keywords (series created by hand or
  // converted), or by an « À payer » line that the conversion will turn into a
  // series: proposing them here too would make a double.
  const legacy = planConversion({ expenses, recurrings: decided, occurrences: [], tontines: [] })
    .flatMap((l) => (l.action.kind === "new" || l.action.kind === "attach" ? l.action.keywords : []));
  const covered = (tx: Tx) =>
    decided.some((r) => r.type === tx.type && r.keywords.length > 0 && keywordsOf(r).some((k) => labelHasKeyword(tx.label, k)))
    || (tx.type === "expense" && legacy.some((k) => labelHasKeyword(tx.label, k)));
  const groups = new Map<string, Tx[]>();
  for (const tx of toTx(incomes, expenses)) {
    const sig = signatureFor(tx.label);
    if (!sig || tx.amount <= 0) continue;
    const key = `${tx.type}|${sig}`;
    if (known.has(key) || covered(tx)) continue;
    const list = groups.get(key);
    if (list) list.push(tx);
    else groups.set(key, [tx]);
  }

  const result: RecurringCandidate[] = [];
  for (const [key, all] of groups) {
    if (all.length < MIN_OCCURRENCES) continue;
    // One occurrence per day (a split payment counts once).
    const byDay = new Map<string, Tx>();
    for (const tx of all.sort((a, b) => a.date.localeCompare(b.date))) byDay.set(tx.date, tx);
    const series = [...byDay.values()].slice(-LOOKBACK);
    if (series.length < MIN_OCCURRENCES) continue;

    const frequency = frequencyOf(series.map((t) => t.date));
    if (!frequency) continue;

    const mid = median(series.map((t) => t.amount));
    const variableAmount = series.some((t) => Math.abs(t.amount - mid) > Math.max(mid * AMOUNT_TOLERANCE, 1));
    if (variableAmount && frequency !== "monthly") continue;

    const last = series[series.length - 1];
    // Still running: not more than one and a half periods without it.
    if (daysBetween(last.date, today) > PERIOD[frequency].days * 1.5 + 5) continue;

    const [type, signature] = key.split("|") as ["income" | "expense", string];
    result.push({
      type,
      signature,
      label: last.label,
      category: last.category,
      amount: last.amount,
      frequency,
      lastDate: last.date,
      variableAmount,
      count: series.length,
    });
  }
  return result.sort((a, b) => b.amount - a.amount);
}
