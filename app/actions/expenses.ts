"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { serializeExpense } from "@/lib/serialize";
import type { Expense } from "@/types";
import { requireUserId } from "./_session";
import { resolveAccountId } from "./_accounts";

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date");

const expenseInput = z.object({
  date: dateString,
  description: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(100),
  amount: z.number().finite().nonnegative(),
  status: z.enum(["Paid", "Pending"]),
  // Phase 3: bank account; null = main account, absent = unchanged.
  accountId: z.string().max(100).nullish(),
  // Phase 4: shared charge — the owner's share in percent; null = not shared, absent = unchanged.
  sharedPercent: z.number().int().min(0).max(100).nullish(),
});

export type ExpenseInput = z.infer<typeof expenseInput>;

export async function createExpense(input: ExpenseInput): Promise<Expense> {
  const userId = await requireUserId();
  const data = expenseInput.parse(input);

  const row = await prisma.expense.create({
    data: {
      userId,
      accountId: (await resolveAccountId(userId, data.accountId)) ?? null,
      date: new Date(data.date),
      description: data.description,
      category: data.category,
      amount: data.amount,
      status: data.status,
      ...(data.sharedPercent !== undefined ? { sharedPercent: data.sharedPercent } : {}),
    },
  });
  return serializeExpense(row);
}

export async function updateExpense(id: string, input: ExpenseInput): Promise<Expense> {
  const userId = await requireUserId();
  const data = expenseInput.parse(input);

  const result = await prisma.expense.updateMany({
    where: { id, userId },
    data: {
      ...(await accountPatch(userId, data.accountId)),
      date: new Date(data.date),
      description: data.description,
      category: data.category,
      amount: data.amount,
      status: data.status,
      ...(data.sharedPercent !== undefined ? { sharedPercent: data.sharedPercent } : {}),
    },
  });
  if (result.count === 0) throw new Error("NOT_FOUND");

  const row = await prisma.expense.findFirstOrThrow({ where: { id, userId } });
  return serializeExpense(row);
}

export async function deleteExpense(id: string): Promise<{ ok: true }> {
  const userId = await requireUserId();
  await prisma.expense.deleteMany({ where: { id, userId } });
  return { ok: true };
}

async function accountPatch(userId: string, accountId: string | null | undefined) {
  const resolved = await resolveAccountId(userId, accountId);
  return resolved === undefined ? {} : { accountId: resolved };
}
