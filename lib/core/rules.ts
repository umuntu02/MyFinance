import { serializeRule } from "@/lib/serialize";
import { prisma } from "@/lib/prisma";
import type { CategoryRule } from "@/types";
import type { Db } from "./db";

/** The user's categorisation rules, by keyword, serialised as the app loads them. */
export async function loadRules(userId: string, db: Db = prisma): Promise<CategoryRule[]> {
  const rows = await db.categoryRule.findMany({ where: { userId }, orderBy: { keyword: "asc" } });
  return rows.map(serializeRule);
}
