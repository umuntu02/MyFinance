import { normalizeLabel } from "@/lib/categorize";
import type { Expense, Income, TransferLink } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Internal transfer detection (phase 2).
//
// Money moved between the user's own accounts shows up twice in their history:
// an expense (out of account A) and an income of the same amount (into
// account B) a few days apart at most. Such pairs are only PROPOSED — the user
// confirms or dismisses each one (app/actions/transfers.ts).
//
// To avoid proposing a rent payment and a salary that merely share an amount,
// a pair needs at least one leg whose label looks like a transfer ("VIR",
// "VIREMENT", "LIVRET"…) or both legs on the same day. Each transaction is
// used in at most one pair; pairs already decided are never proposed again.
// ─────────────────────────────────────────────────────────────────────────────

export const TRANSFER_MAX_DAYS = 3;

const HINTS = [
  "vir", "virement", "vrt", "transfert", "transfer", "livret", "epargne", "ldds", "lep", "pel",
  "compte courant", "compte joint", "approvisionnement", "alimentation compte",
];
const HINT_WORDS = HINTS.map((h) => normalizeLabel(h).split(" "));

export function looksLikeTransfer(label: string): boolean {
  const w = normalizeLabel(label).split(" ");
  return HINT_WORDS.some((hint) =>
    w.some((_, i) => hint.every((part, j) => w[i + j] === part)),
  );
}

export type TransferCandidate = {
  expense: Expense;
  income: Income;
  days: number;
};

const DAY = 86_400_000;
const cents = (n: number) => Math.round(n * 100);
const dayDiff = (a: string, b: string) => Math.round(Math.abs(Date.parse(a) - Date.parse(b)) / DAY);

export function findTransferCandidates(
  expenses: Expense[],
  incomes: Income[],
  decided: TransferLink[],
  maxDays = TRANSFER_MAX_DAYS,
): TransferCandidate[] {
  const usedExpense = new Set(decided.map((t) => t.expenseId));
  const usedIncome = new Set(decided.map((t) => t.incomeId));

  // Index incomes by amount in cents.
  const byAmount = new Map<number, Income[]>();
  for (const i of incomes) {
    if (usedIncome.has(i.id) || i.amount <= 0) continue;
    const k = cents(i.amount);
    const list = byAmount.get(k);
    if (list) list.push(i);
    else byAmount.set(k, [i]);
  }

  const options: (TransferCandidate & { score: number })[] = [];
  for (const e of expenses) {
    if (usedExpense.has(e.id) || e.amount <= 0) continue;
    for (const i of byAmount.get(cents(e.amount)) ?? []) {
      const days = dayDiff(e.date, i.date);
      if (days > maxDays) continue;
      const hinted = looksLikeTransfer(e.description) || looksLikeTransfer(i.source);
      if (!hinted && days !== 0) continue;
      options.push({ expense: e, income: i, days, score: (hinted ? 0 : 10) + days });
    }
  }

  // Best pairs first (labelled as transfers, then closest dates); each
  // transaction used once.
  options.sort((a, b) => a.score - b.score || b.expense.date.localeCompare(a.expense.date));
  const takenE = new Set<string>();
  const takenI = new Set<string>();
  const result: TransferCandidate[] = [];
  for (const o of options) {
    if (takenE.has(o.expense.id) || takenI.has(o.income.id)) continue;
    takenE.add(o.expense.id);
    takenI.add(o.income.id);
    result.push({ expense: o.expense, income: o.income, days: o.days });
  }
  return result.sort((a, b) => b.expense.date.localeCompare(a.expense.date));
}
