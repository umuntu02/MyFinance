"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { keywordFor, normalizeLabel } from "@/lib/categorize";
import { serializeRule } from "@/lib/serialize";
import type { CategoryRule } from "@/types";
import { requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Categorisation rules (phase 2). Scoped to the session user: every query
// filters on userId, ids from the client are only ever matched together with
// it. A rule may only point to a category the user actually has.
// ─────────────────────────────────────────────────────────────────────────────

const ruleInput = z.object({
  type: z.enum(["income", "expense"]),
  keyword: z.string().trim().min(1).max(60),
  category: z.string().trim().min(1).max(100),
});

export type RuleInput = z.infer<typeof ruleInput>;

async function assertCategory(userId: string, type: "income" | "expense", name: string) {
  const found = await prisma.category.findFirst({ where: { userId, type, name }, select: { id: true } });
  if (!found) throw new Error("UNKNOWN_CATEGORY");
}

/** Create or replace the rule for (type, keyword). */
export async function saveRule(input: RuleInput): Promise<CategoryRule> {
  const userId = await requireUserId();
  const data = ruleInput.parse(input);
  const keyword = normalizeLabel(data.keyword);
  if (!keyword) throw new Error("INVALID_KEYWORD");
  await assertCategory(userId, data.type, data.category);

  const row = await prisma.categoryRule.upsert({
    where: { userId_type_keyword: { userId, type: data.type, keyword } },
    update: { category: data.category },
    create: { userId, type: data.type, keyword, category: data.category },
  });
  return serializeRule(row);
}

/** Edit a rule (keyword and/or category). */
export async function updateRule(id: string, input: RuleInput): Promise<CategoryRule> {
  const userId = await requireUserId();
  const data = ruleInput.parse(input);
  const keyword = normalizeLabel(data.keyword);
  if (!keyword) throw new Error("INVALID_KEYWORD");
  await assertCategory(userId, data.type, data.category);

  const { count } = await prisma.categoryRule.updateMany({
    where: { id, userId },
    data: { type: data.type, keyword, category: data.category },
  });
  if (count === 0) throw new Error("NOT_FOUND");
  const row = await prisma.categoryRule.findFirstOrThrow({ where: { id, userId } });
  return serializeRule(row);
}

export async function deleteRules(ids: string[]): Promise<void> {
  const userId = await requireUserId();
  const list = z.array(z.string().min(1)).max(1000).parse(ids);
  await prisma.categoryRule.deleteMany({ where: { id: { in: list }, userId } });
}

const correctionInput = z.object({
  label: z.string().max(500),
  type: z.enum(["income", "expense"]),
  category: z.string().trim().min(1).max(100),
});

/**
 * Learn from corrections: the user changed the category of a transaction (in
 * the edit dialog or the import preview). Its label's main word becomes a
 * rule for next time. Returns the rules created/updated (corrections whose
 * label yields no usable keyword are skipped).
 */
export async function learnFromCorrections(
  corrections: z.infer<typeof correctionInput>[],
): Promise<CategoryRule[]> {
  const userId = await requireUserId();
  const list = z.array(correctionInput).max(5000).parse(corrections);

  // Last correction wins for the same keyword.
  const byKey = new Map<string, { type: "income" | "expense"; keyword: string; category: string }>();
  for (const c of list) {
    const keyword = keywordFor(c.label);
    if (keyword) byKey.set(`${c.type}|${keyword}`, { type: c.type, keyword, category: c.category });
  }
  if (byKey.size === 0) return [];

  const owned = await prisma.category.findMany({ where: { userId }, select: { type: true, name: true } });
  const ok = new Set(owned.map((c) => `${c.type}|${c.name}`));

  const saved: CategoryRule[] = [];
  for (const r of byKey.values()) {
    if (!ok.has(`${r.type}|${r.category}`)) continue;
    const row = await prisma.categoryRule.upsert({
      where: { userId_type_keyword: { userId, type: r.type, keyword: r.keyword } },
      update: { category: r.category },
      create: { userId, ...r },
    });
    saved.push(serializeRule(row));
  }
  return saved;
}
