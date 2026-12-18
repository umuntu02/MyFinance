import { normalizeLabel } from "@/lib/categorize";
import { serializeRule } from "@/lib/serialize";
import { prisma } from "@/lib/prisma";
import type { CategoryRule } from "@/types";
import type { Db } from "./db";
import { checkCategory, type TxType } from "./transactions";

/** The user's categorisation rules, by keyword, serialised as the app loads them. */
export async function loadRules(userId: string, db: Db = prisma): Promise<CategoryRule[]> {
  const rows = await db.categoryRule.findMany({ where: { userId }, orderBy: { keyword: "asc" } });
  return rows.map(serializeRule);
}

/** A rule as stored, with its dates. */
export type RuleRow = {
  id: string;
  type: TxType;
  keyword: string;
  category: string;
  createdAt: Date;
  updatedAt: Date;
};

const ruleSelect = { id: true, type: true, keyword: true, category: true, createdAt: true, updatedAt: true } as const;

/** The user's rule for this type and (already normalised) keyword, if any. */
export async function findRule(userId: string, type: TxType, keyword: string, db: Db = prisma): Promise<RuleRow | null> {
  return db.categoryRule.findUnique({ where: { userId_type_keyword: { userId, type, keyword } }, select: ruleSelect });
}

/**
 * Add the rule "a label of this type holding `keyword` gets `category`", the
 * keyword normalised as the app stores it (lower case, no accents). Never
 * replaces an existing rule: if the user already has one for this type and
 * keyword, it is returned untouched with `created: false`. Throws
 * INVALID_KEYWORD (nothing left once normalised) or UNKNOWN_CATEGORY.
 */
export async function addRule(
  userId: string,
  input: { type: TxType; keyword: string; category: string },
  db: Db = prisma,
): Promise<{ row: RuleRow; created: boolean }> {
  const keyword = normalizeLabel(input.keyword);
  if (!keyword) throw new Error("INVALID_KEYWORD");
  const { type, category } = await checkCategory(userId, input.type, input.category, db);

  // ON CONFLICT DO NOTHING: a rule created meanwhile for the same type and
  // keyword stands (no error, which would abort a surrounding transaction).
  const { count } = await db.categoryRule.createMany({ data: [{ userId, type, keyword, category }], skipDuplicates: true });
  const row = await findRule(userId, type, keyword, db);
  if (!row) throw new Error("NOT_FOUND");
  return { row, created: count === 1 };
}
