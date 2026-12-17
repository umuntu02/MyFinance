// Budget usage thresholds — one rule for every budget indicator.
//   < 80 %        → "ok"       (green)
//   80 % – 99.9 % → "warning"  (orange)
//   ≥ 100 %       → "over"     (red)
// The UI always pairs the colour with a text, never colour alone.

export const BUDGET_WARNING_PCT = 80;
export const BUDGET_OVER_PCT = 100;

export type BudgetStatus = "ok" | "warning" | "over" | "none";

/** `used` and `budget` in money; returns the usage percentage and its status. */
export function budgetUsage(used: number, budget: number): { percent: number; status: BudgetStatus } {
  if (!(budget > 0)) return { percent: 0, status: "none" };
  const percent = (used / budget) * 100;
  return { percent, status: budgetStatus(percent) };
}

export function budgetStatus(percent: number): BudgetStatus {
  if (!Number.isFinite(percent)) return "none";
  if (percent >= BUDGET_OVER_PCT) return "over";
  if (percent >= BUDGET_WARNING_PCT) return "warning";
  return "ok";
}
