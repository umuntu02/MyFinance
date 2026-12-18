import { z } from "zod";

import { serializeExpense, serializeIncome } from "@/lib/serialize";
import { prisma } from "@/lib/prisma";
import type { Expense, Income } from "@/types";
import type { Db } from "./db";

// ─────────────────────────────────────────────────────────────────────────────
// Transactions core (shared by the Server Actions and the MCP server). Every
// function takes the user id first and scopes each query to it: the callers
// get it from the session (requireUserId) or from a verified OAuth access.
// ─────────────────────────────────────────────────────────────────────────────

export type TxType = "income" | "expense";

const kind = z.enum(["income", "expense"]);
const idList = z.array(z.string().min(1)).min(1).max(10000);
const categoryName = z.string().trim().min(1).max(100);

const transferSelect = { select: { id: true, status: true } } as const;

/** The user's incomes, newest first, serialised exactly as the app loads them. */
export async function loadIncomes(userId: string, db: Db = prisma): Promise<Income[]> {
  const rows = await db.income.findMany({ where: { userId }, orderBy: { date: "desc" }, include: { transfer: transferSelect } });
  return rows.map(serializeIncome);
}

/** The user's expenses, newest first, serialised exactly as the app loads them. */
export async function loadExpenses(userId: string, db: Db = prisma): Promise<Expense[]> {
  const rows = await db.expense.findMany({ where: { userId }, orderBy: { date: "desc" }, include: { transfer: transferSelect } });
  return rows.map(serializeExpense);
}

/**
 * Validate a category change: the type, the ids and a category the user has
 * for that type. Throws UNKNOWN_CATEGORY otherwise. Returns the clean values.
 */
export async function checkCategoryChange(
  userId: string,
  type: TxType,
  ids: string[],
  category: string,
  db: Db = prisma,
): Promise<{ type: TxType; ids: string[]; category: string }> {
  const t = kind.parse(type);
  const list = idList.parse(ids);
  const name = categoryName.parse(category);
  const owned = await db.category.findFirst({ where: { userId, type: t, name }, select: { id: true } });
  if (!owned) throw new Error("UNKNOWN_CATEGORY");
  return { type: t, ids: list, category: name };
}

/**
 * Set the category of many transactions of one type. Ids of other users'
 * rows are ignored. Never learns a rule. Returns how many rows changed.
 */
export async function setCategory(
  userId: string,
  type: TxType,
  ids: string[],
  category: string,
  db: Db = prisma,
): Promise<{ count: number }> {
  const v = await checkCategoryChange(userId, type, ids, category, db);
  const where = { id: { in: v.ids }, userId };
  const { count } =
    v.type === "income"
      ? await db.income.updateMany({ where, data: { category: v.category } })
      : await db.expense.updateMany({ where, data: { category: v.category } });
  return { count };
}
