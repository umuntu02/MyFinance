import { serializeCategory } from "@/lib/serialize";
import { prisma } from "@/lib/prisma";
import type { Category } from "@/types";
import type { Db } from "./db";

/** The user's categories (both types), by name, serialised as the app loads them. */
export async function loadCategories(userId: string, db: Db = prisma): Promise<Category[]> {
  const rows = await db.category.findMany({ where: { userId }, orderBy: { name: "asc" } });
  return rows.map(serializeCategory);
}
