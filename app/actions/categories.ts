"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { CategoryType } from "@/generated/client";
import { serializeCategory } from "@/lib/serialize";
import type { Category } from "@/types";
import { requireUserId } from "./_session";

const categoryInput = z.object({
  name: z.string().trim().min(1).max(60),
  icon: z.string().trim().min(1).max(60),
  type: z.enum(["income", "expense"]),
});

export type CategoryInput = z.infer<typeof categoryInput>;

export async function createCategory(input: CategoryInput): Promise<Category> {
  const userId = await requireUserId();
  const data = categoryInput.parse(input);

  // Reject duplicates per the @@unique([userId, type, name]) constraint.
  const existing = await prisma.category.findFirst({
    where: { userId, type: data.type as CategoryType, name: data.name },
  });
  if (existing) throw new Error("DUPLICATE");

  const row = await prisma.category.create({
    data: {
      userId,
      name: data.name,
      icon: data.icon,
      type: data.type as CategoryType,
      isDefault: false,
    },
  });
  return serializeCategory(row);
}

export async function deleteCategory(id: string): Promise<{ ok: true }> {
  const userId = await requireUserId();
  // Only the owner's category is touched; existing transactions keep their
  // category label (a plain string), so removing a category never orphans data.
  await prisma.category.deleteMany({ where: { id, userId } });
  return { ok: true };
}

/** Set (or clear, with null) the monthly budget of one of the user's expense categories. */
export async function setCategoryBudget(id: string, budget: number | null): Promise<Category> {
  const userId = await requireUserId();
  const value = z.number().finite().nonnegative().max(1e9).nullable().parse(budget);
  const { count } = await prisma.category.updateMany({
    where: { id: z.string().min(1).parse(id), userId, type: "expense" },
    data: { monthlyBudget: value && value > 0 ? value : null },
  });
  if (count === 0) throw new Error("NOT_FOUND");
  return serializeCategory(await prisma.category.findFirstOrThrow({ where: { id, userId } }));
}
