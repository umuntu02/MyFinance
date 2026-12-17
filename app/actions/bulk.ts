"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Bulk edits (phase 2): change the category of, or delete, many transactions
// at once. The UI confirms first and gives a few seconds to undo before these
// run. Every query is scoped to the session user (ids of other users' rows are
// silently ignored).
// ─────────────────────────────────────────────────────────────────────────────

const kind = z.enum(["income", "expense"]);
const ids = z.array(z.string().min(1)).min(1).max(10000);

export async function bulkSetCategory(
  type: "income" | "expense",
  idList: string[],
  category: string,
): Promise<{ count: number }> {
  const userId = await requireUserId();
  const t = kind.parse(type);
  const list = ids.parse(idList);
  const name = z.string().trim().min(1).max(100).parse(category);
  const owned = await prisma.category.findFirst({ where: { userId, type: t, name }, select: { id: true } });
  if (!owned) throw new Error("UNKNOWN_CATEGORY");

  const where = { id: { in: list }, userId };
  const { count } =
    t === "income"
      ? await prisma.income.updateMany({ where, data: { category: name } })
      : await prisma.expense.updateMany({ where, data: { category: name } });
  return { count };
}

export async function bulkDelete(type: "income" | "expense", idList: string[]): Promise<{ count: number }> {
  const userId = await requireUserId();
  const t = kind.parse(type);
  const where = { id: { in: ids.parse(idList) }, userId };
  const { count } =
    t === "income" ? await prisma.income.deleteMany({ where }) : await prisma.expense.deleteMany({ where });
  return { count };
}
