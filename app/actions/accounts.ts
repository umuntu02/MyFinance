"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { serializeAccount } from "@/lib/serialize";
import type { BankAccount } from "@/types";
import { requireUserId } from "./_session";
import { resolveAccountId } from "./_accounts";

// ─────────────────────────────────────────────────────────────────────────────
// Bank accounts (phase 3). Scoped to the session user. The first account a
// user creates is their main account: transactions without an account belong
// to it, so nothing existing has to be rewritten. The main account cannot be
// deleted; deleting another one moves its transactions back to the main one
// (ON DELETE SET NULL) — no transaction is ever deleted here.
// ─────────────────────────────────────────────────────────────────────────────

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date");

const accountInput = z.object({
  name: z.string().trim().min(1).max(60),
  balance: z.number().finite().min(-1e9).max(1e9),
  balanceDate: dateString,
});

export type AccountInput = z.infer<typeof accountInput>;

export async function createAccount(input: AccountInput): Promise<BankAccount> {
  const userId = await requireUserId();
  const data = accountInput.parse(input);
  if (await prisma.bankAccount.findFirst({ where: { userId, name: data.name }, select: { id: true } })) {
    throw new Error("DUPLICATE");
  }
  const hasMain = await prisma.bankAccount.findFirst({ where: { userId, isMain: true }, select: { id: true } });
  const row = await prisma.bankAccount.create({
    data: {
      userId,
      name: data.name,
      isMain: !hasMain,
      balance: data.balance,
      balanceDate: new Date(data.balanceDate),
    },
  });
  return serializeAccount(row);
}

export async function updateAccount(id: string, input: AccountInput): Promise<BankAccount> {
  const userId = await requireUserId();
  const data = accountInput.parse(input);
  const clash = await prisma.bankAccount.findFirst({ where: { userId, name: data.name, NOT: { id } }, select: { id: true } });
  if (clash) throw new Error("DUPLICATE");
  const { count } = await prisma.bankAccount.updateMany({
    where: { id, userId },
    data: { name: data.name, balance: data.balance, balanceDate: new Date(data.balanceDate) },
  });
  if (count === 0) throw new Error("NOT_FOUND");
  return serializeAccount(await prisma.bankAccount.findFirstOrThrow({ where: { id, userId } }));
}

export async function deleteAccount(id: string): Promise<{ ok: true }> {
  const userId = await requireUserId();
  const account = await prisma.bankAccount.findFirst({ where: { id: z.string().min(1).parse(id), userId } });
  if (!account) return { ok: true };
  if (account.isMain) throw new Error("CANNOT_DELETE_MAIN");
  await prisma.bankAccount.deleteMany({ where: { id, userId } });
  return { ok: true };
}

const kind = z.enum(["income", "expense"]);
const ids = z.array(z.string().min(1)).min(1).max(10000);

/** Move many transactions to an account (null = main account). */
export async function bulkSetAccount(
  type: "income" | "expense",
  idList: string[],
  accountId: string | null,
): Promise<{ count: number }> {
  const userId = await requireUserId();
  const t = kind.parse(type);
  const list = ids.parse(idList);
  const target = (await resolveAccountId(userId, z.string().max(100).nullable().parse(accountId))) ?? null;
  const where = { id: { in: list }, userId };
  const { count } =
    t === "income"
      ? await prisma.income.updateMany({ where, data: { accountId: target } })
      : await prisma.expense.updateMany({ where, data: { accountId: target } });
  return { count };
}

/** Put transactions back on the accounts they had (undo of bulkSetAccount). */
export async function restoreAccounts(
  type: "income" | "expense",
  previous: Record<string, string | null>,
): Promise<{ count: number }> {
  const userId = await requireUserId();
  const t = kind.parse(type);
  const entries = Object.entries(z.record(z.string().min(1), z.string().max(100).nullable()).parse(previous));
  // Group by target account so each group is one update.
  const groups = new Map<string | null, string[]>();
  for (const [txId, acc] of entries) {
    const target = (await resolveAccountId(userId, acc)) ?? null;
    groups.set(target, [...(groups.get(target) ?? []), txId]);
  }
  let count = 0;
  for (const [target, txIds] of groups) {
    const where = { id: { in: txIds }, userId };
    count += (t === "income"
      ? await prisma.income.updateMany({ where, data: { accountId: target } })
      : await prisma.expense.updateMany({ where, data: { accountId: target } })).count;
  }
  return { count };
}
