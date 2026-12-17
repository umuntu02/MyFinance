import { z } from "zod";
import type { CoupleShares } from "@/types";

// Couple space (phase 4): what one person shares. Nothing by default.

export const NO_SHARES: CoupleShares = { charges: false, accountIds: [], budget: false, goals: false };

export const sharesSchema = z.object({
  charges: z.boolean(),
  accountIds: z.array(z.string().min(1).max(100)).max(50),
  budget: z.boolean(),
  goals: z.boolean(),
});

/** Read shares stored as JSON; anything malformed means "nothing shared". */
export function parseShares(value: unknown): CoupleShares {
  const parsed = sharesSchema.safeParse(value);
  return parsed.success ? parsed.data : NO_SHARES;
}

export function sharesNothing(s: CoupleShares): boolean {
  return !s.charges && !s.budget && !s.goals && s.accountIds.length === 0;
}

/**
 * Who owes whom for shared charges. Each charge says the share of its owner;
 * the partner owes the rest. Positive = the partner owes me.
 */
export function settlement(
  mine: { amount: number; sharedPercent?: number }[],
  theirs: { amount: number; sharedPercent?: number }[],
): number {
  // In cents, each share rounded to the cent.
  const owed = (list: { amount: number; sharedPercent?: number }[]) =>
    list.reduce((sum, e) => sum + Math.round((Math.round(e.amount * 100) * (100 - (e.sharedPercent ?? 100))) / 100), 0);
  return (owed(mine) - owed(theirs)) / 100;
}
