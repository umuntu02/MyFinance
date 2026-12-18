"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { setCategory } from "@/lib/core/transactions";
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
  return setCategory(userId, type, idList, category);
}

export async function bulkDelete(type: "income" | "expense", idList: string[]): Promise<{ count: number }> {
  const userId = await requireUserId();
  const t = kind.parse(type);
  const where = { id: { in: ids.parse(idList) }, userId };
  const { count } =
    t === "income" ? await prisma.income.deleteMany({ where }) : await prisma.expense.deleteMany({ where });
  return { count };
}
