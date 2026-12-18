import { z } from "zod";

import { serializeTransfer } from "@/lib/serialize";
import { prisma } from "@/lib/prisma";
import type { TransferLink } from "@/types";
import type { Db } from "./db";

// ─────────────────────────────────────────────────────────────────────────────
// Internal transfers core (shared by the Server Actions and the MCP server).
// A proposed pair is only recorded once the user decides: "confirmed" (both
// legs then leave every total; nothing is deleted) or "dismissed" (not
// proposed again). Both legs must belong to the user and have the same amount.
// ─────────────────────────────────────────────────────────────────────────────

export type TransferStatus = "confirmed" | "dismissed";

/** A stored decision, with its timestamps (for the MCP change log). */
export type TransferRow = {
  id: string;
  expenseId: string;
  incomeId: string;
  status: TransferStatus;
  createdAt: Date;
  updatedAt: Date;
};

const pairInput = z.object({ expenseId: z.string().min(1), incomeId: z.string().min(1) });
const transferId = z.string().min(1);

/** The user's decided pairs, oldest first, serialised as the app loads them. */
export async function loadTransfers(userId: string, db: Db = prisma): Promise<TransferLink[]> {
  const rows = await db.transfer.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  return rows.map(serializeTransfer);
}

/**
 * Record the user's decision on a pair. Throws NOT_FOUND (a leg missing or
 * another user's), AMOUNT_MISMATCH, or ALREADY_LINKED (a leg already in
 * another pair). Re-deciding the same pair updates its status. Returns the
 * previous decision on that pair (null if none) and the stored one.
 */
export async function decideTransfer(
  userId: string,
  pair: { expenseId: string; incomeId: string },
  status: TransferStatus,
  db: Db = prisma,
): Promise<{ before: TransferRow | null; row: TransferRow }> {
  const { expenseId, incomeId } = pairInput.parse(pair);

  const [expense, income] = await Promise.all([
    db.expense.findFirst({ where: { id: expenseId, userId }, select: { amount: true } }),
    db.income.findFirst({ where: { id: incomeId, userId }, select: { amount: true } }),
  ]);
  if (!expense || !income) throw new Error("NOT_FOUND");
  if (!expense.amount.equals(income.amount)) throw new Error("AMOUNT_MISMATCH");

  // A leg already in another decision cannot be reused.
  const existing = await db.transfer.findFirst({
    where: { userId, OR: [{ expenseId }, { incomeId }] },
  });
  if (existing && !(existing.expenseId === expenseId && existing.incomeId === incomeId)) {
    throw new Error("ALREADY_LINKED");
  }

  const row = existing
    ? await db.transfer.update({ where: { id: existing.id }, data: { status } })
    : await db.transfer.create({ data: { userId, expenseId, incomeId, status } });
  return { before: existing, row };
}

/**
 * Forget a decision: a confirmed pair counts in the totals again, a dismissed
 * one may be proposed again. Returns the removed decision (null if none).
 */
export async function removeTransfer(userId: string, id: string, db: Db = prisma): Promise<TransferRow | null> {
  const found = await db.transfer.findFirst({ where: { id: transferId.parse(id), userId } });
  if (!found) return null;
  await db.transfer.deleteMany({ where: { id: found.id, userId } });
  return found;
}
