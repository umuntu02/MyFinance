import { z } from "zod";

import { normalizeLabel } from "@/lib/categorize";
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
  const list = idList.parse(ids);
  const v = await checkCategory(userId, type, category, db);
  return { ...v, ids: list };
}

/** The type and a category the user has for it; throws UNKNOWN_CATEGORY otherwise. */
export async function checkCategory(userId: string, type: TxType, category: string, db: Db = prisma): Promise<{ type: TxType; category: string }> {
  const t = kind.parse(type);
  const name = categoryName.parse(category);
  const owned = await db.category.findFirst({ where: { userId, type: t, name }, select: { id: true } });
  if (!owned) throw new Error("UNKNOWN_CATEGORY");
  return { type: t, category: name };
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

// ── Filtered listing (MCP list_transactions / bulk_update_category) ─────────

export type TransactionFilter = {
  type: TxType | "all";
  from?: string; // "YYYY-MM-DD", inclusive
  to?: string; // "YYYY-MM-DD", inclusive
  accountId?: string;
  category?: string;
  search?: string; // matched on the normalised label (normalizeLabel)
  minAmount?: number;
  maxAmount?: number;
  status?: "paid" | "pending"; // incomes are always "paid"
  includeTransfers?: boolean; // confirmed internal transfers, left out by default
};

export type TransactionRow = {
  id: string;
  type: TxType;
  date: string;
  label: string;
  amount: number;
  category: string;
  accountId: string | null; // the main account's id for rows without an account
  status: "paid" | "pending";
  transferStatus: "confirmed" | "dismissed" | null;
  updatedAt: Date;
};

const asDate = (d: string) => new Date(`${d}T00:00:00.000Z`);

/**
 * Every transaction of the user matching the filter, newest first (then by
 * type and id, a stable order). An account id the user does not own matches
 * nothing. Confirmed internal transfers are left out unless asked for, as in
 * every total of the app (`counted`).
 */
export async function findTransactions(userId: string, filter: TransactionFilter, db: Db = prisma): Promise<TransactionRow[]> {
  const accounts = await db.bankAccount.findMany({ where: { userId }, select: { id: true, isMain: true } });
  const mainId = accounts.find((a) => a.isMain)?.id ?? null;

  let accountWhere: object = {};
  if (filter.accountId) {
    const owned = accounts.find((a) => a.id === filter.accountId);
    if (!owned) return [];
    accountWhere = owned.isMain ? { OR: [{ accountId: null }, { accountId: owned.id }] } : { accountId: owned.id };
  }
  const date =
    filter.from || filter.to
      ? { ...(filter.from ? { gte: asDate(filter.from) } : {}), ...(filter.to ? { lte: asDate(filter.to) } : {}) }
      : undefined;
  const amount =
    filter.minAmount !== undefined || filter.maxAmount !== undefined
      ? {
          ...(filter.minAmount !== undefined ? { gte: filter.minAmount } : {}),
          ...(filter.maxAmount !== undefined ? { lte: filter.maxAmount } : {}),
        }
      : undefined;
  const base = {
    userId,
    ...accountWhere,
    ...(date ? { date } : {}),
    ...(amount ? { amount } : {}),
    ...(filter.category ? { category: filter.category } : {}),
  };
  const transfer = { select: { status: true } } as const;

  const wantIncome = filter.type !== "expense" && filter.status !== "pending";
  const wantExpense = filter.type !== "income";
  const [incomes, expenses] = await Promise.all([
    wantIncome ? db.income.findMany({ where: base, include: { transfer } }) : [],
    wantExpense
      ? db.expense.findMany({
          where: { ...base, ...(filter.status ? { status: filter.status === "pending" ? "Pending" : "Paid" } : {}) },
          include: { transfer },
        })
      : [],
  ]);

  const rows: TransactionRow[] = [
    ...incomes.map((r) => ({
      id: r.id,
      type: "income" as const,
      date: r.date.toISOString().slice(0, 10),
      label: r.source,
      amount: Number(r.amount),
      category: r.category,
      accountId: r.accountId ?? mainId,
      status: "paid" as const,
      transferStatus: r.transfer?.status ?? null,
      updatedAt: r.updatedAt,
    })),
    ...expenses.map((r) => ({
      id: r.id,
      type: "expense" as const,
      date: r.date.toISOString().slice(0, 10),
      label: r.description,
      amount: Number(r.amount),
      category: r.category,
      accountId: r.accountId ?? mainId,
      status: r.status === "Pending" ? ("pending" as const) : ("paid" as const),
      transferStatus: r.transfer?.status ?? null,
      updatedAt: r.updatedAt,
    })),
  ];

  // A search with nothing left after normalising (only symbols, spaces or a
  // non-Latin script) matches nothing: it must never widen to every row.
  const searching = filter.search !== undefined;
  const needle = searching ? normalizeLabel(filter.search ?? "") : "";
  if (searching && !needle) return [];
  return rows
    .filter((r) => filter.includeTransfers || r.transferStatus !== "confirmed")
    .filter((r) => !searching || normalizeLabel(r.label).includes(needle))
    .sort(compareRows);
}

/** Newest first, then expenses before incomes, then by id. */
export function compareRows(a: { date: string; type: string; id: string }, b: { date: string; type: string; id: string }): number {
  return b.date.localeCompare(a.date) || a.type.localeCompare(b.type) || a.id.localeCompare(b.id);
}
