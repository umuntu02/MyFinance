"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { serializeTransfer } from "@/lib/serialize";
import type { TransferLink } from "@/types";
import { requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Internal transfers (phase 2). A proposed pair is only recorded once the user
// decides: "confirmed" (both legs then leave every total; nothing is deleted)
// or "dismissed" (not proposed again). Both legs must belong to the session
// user and have the same amount.
// ─────────────────────────────────────────────────────────────────────────────

const pairInput = z.object({ expenseId: z.string().min(1), incomeId: z.string().min(1) });

async function decide(
  pair: z.infer<typeof pairInput>,
  status: "confirmed" | "dismissed",
): Promise<TransferLink> {
  const userId = await requireUserId();
  const { expenseId, incomeId } = pairInput.parse(pair);

  const [expense, income] = await Promise.all([
    prisma.expense.findFirst({ where: { id: expenseId, userId }, select: { amount: true } }),
    prisma.income.findFirst({ where: { id: incomeId, userId }, select: { amount: true } }),
  ]);
  if (!expense || !income) throw new Error("NOT_FOUND");
  if (!expense.amount.equals(income.amount)) throw new Error("AMOUNT_MISMATCH");

  // A leg already in another decision cannot be reused.
  const existing = await prisma.transfer.findFirst({
    where: { userId, OR: [{ expenseId }, { incomeId }] },
  });
  if (existing && !(existing.expenseId === expenseId && existing.incomeId === incomeId)) {
    throw new Error("ALREADY_LINKED");
  }

  const row = existing
    ? await prisma.transfer.update({ where: { id: existing.id }, data: { status } })
    : await prisma.transfer.create({ data: { userId, expenseId, incomeId, status } });
  return serializeTransfer(row);
}

export async function confirmTransfer(pair: { expenseId: string; incomeId: string }): Promise<TransferLink> {
  return decide(pair, "confirmed");
}

export async function dismissTransfer(pair: { expenseId: string; incomeId: string }): Promise<TransferLink> {
  return decide(pair, "dismissed");
}

/** Forget a decision: a confirmed pair counts in the totals again. */
export async function removeTransfer(id: string): Promise<void> {
  const userId = await requireUserId();
  await prisma.transfer.deleteMany({ where: { id: z.string().min(1).parse(id), userId } });
}
