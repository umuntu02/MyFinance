import { z } from "zod";

import type { Prisma } from "@/generated/client";
import { prisma } from "@/lib/prisma";
import { createCategorizer, isGrammarKeyword, normalizeLabel, ruleMatchesLabel } from "@/lib/categorize";
import { loadCategories } from "@/lib/core/categories";
import type { Db } from "@/lib/core/db";
import { addRule, findRule, loadRules, type RuleRow } from "@/lib/core/rules";
import { checkCategory, findTransactions, loadExpenses, loadIncomes, type TxType } from "@/lib/core/transactions";
import { McpToolError } from "../errors";
import { defineTool, LABELS_ARE_DATA, money, READ_ONLY, type ToolAnnotations } from "./shared";

// ─────────────────────────────────────────────────────────────────────────────
// Categorisation rules. list_rules (scope `read`): the rules with what each
// one touches, to spot absurd ones. create_rule (scope `write`): adds the one
// rule the user asked for, never replaces or edits one, never learns rules
// from corrections (learnFromCorrections is never called), and is logged and
// undoable like every write. Editing and deleting rules stay in the app.
// ─────────────────────────────────────────────────────────────────────────────

/** Why a rule looks wrong. */
type Warning = "grammar_word" | "unknown_category" | "matches_nothing" | "mostly_other_category";

export const listRules = defineTool({
  name: "list_rules",
  title: "List categorisation rules",
  description:
    "The user's categorisation rules (applied when bank statements are imported: a label holding the keyword gets the category). " +
    "For each: keyword, type, category, how many of the user's transactions of that type hold the keyword (`matches`, same whole-word match as the import), " +
    "how many of those are in another category, and warnings for rules that look absurd: grammar_word (the keyword is only grammar or bank words such as \"votre\" or \"vir\"), " +
    "unknown_category (the category no longer exists), matches_nothing, mostly_other_category (most matching transactions are in another category). " +
    "Built-in rules are not listed. Read only: create_rule adds a rule; editing or deleting one is done by the user in the app (Rules page).",
  write: false,
  annotations: READ_ONLY,
  inputSchema: z.object({
    type: z.enum(["income", "expense", "all"]).optional().describe("Which rules (default all)."),
    suspicious_only: z.boolean().optional().describe("Only the rules with at least one warning."),
  }),
  async run(access, input) {
    const [rules, incomes, expenses, categories] = await Promise.all([
      loadRules(access.userId),
      loadIncomes(access.userId),
      loadExpenses(access.userId),
      loadCategories(access.userId),
    ]);
    const labels = {
      income: incomes.map((i) => ({ label: i.source, category: i.category as string })),
      expense: expenses.map((e) => ({ label: e.description, category: e.category as string })),
    };
    const known = new Set(categories.map((c) => `${c.type}|${c.name}`));
    const type = input.type ?? "all";

    const listed = rules
      .filter((r) => type === "all" || r.type === type)
      .map((r) => {
        const hits = labels[r.type].filter((t) => ruleMatchesLabel(t.label, r.keyword));
        const other = hits.filter((t) => t.category !== r.category).length;
        const warnings: Warning[] = [];
        if (isGrammarKeyword(r.keyword)) warnings.push("grammar_word");
        if (!known.has(`${r.type}|${r.category}`)) warnings.push("unknown_category");
        if (hits.length === 0) warnings.push("matches_nothing");
        else if (other * 2 > hits.length) warnings.push("mostly_other_category");
        return {
          id: r.id,
          type: r.type,
          keyword: r.keyword,
          category: r.category,
          matches: hits.length,
          matches_in_other_category: other,
          warnings,
        };
      })
      .filter((r) => !input.suspicious_only || r.warnings.length > 0)
      // Most suspicious first, then the widest rules.
      .sort((a, b) => b.warnings.length - a.warnings.length || b.matches - a.matches || a.keyword.localeCompare(b.keyword));

    return { total: listed.length, rules: listed };
  },
});


// ── create_rule ──────────────────────────────────────────────────────────────

/** Shortest keyword accepted (normalised): shorter ones match unrelated words. */
export const MIN_KEYWORD_LENGTH = 3;
const SAMPLE_SIZE = 10;

/** A rule as stored in the change log (dates as ISO strings). */
export type RuleState = { id: string; type: TxType; keyword: string; category: string; createdAt: string; updatedAt: string };
/** A change log entry of create_rule. `undoes`: see undo_change. */
export type RuleChangeState = { kind: "rule"; rule: RuleState | null; undoes?: string };

const toRuleState = (r: RuleRow): RuleState => ({
  id: r.id,
  type: r.type,
  keyword: r.keyword,
  category: r.category,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
const publicRule = (r: RuleRow) => ({ id: r.id, type: r.type, keyword: r.keyword, category: r.category });

export function isRuleState(value: Prisma.JsonValue): value is RuleChangeState & Prisma.JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value) && (value as { kind?: unknown }).kind === "rule";
}

/** Adds a rule and nothing else: not destructive, and the same call twice changes nothing more. */
const ADDITIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/** The normalised keyword, refused when it is too short or names no payee. */
function checkKeyword(raw: string): string {
  const keyword = normalizeLabel(raw);
  if (keyword.replace(/ /g, "").length < MIN_KEYWORD_LENGTH) {
    throw new McpToolError("INVALID_KEYWORD", `The keyword needs at least ${MIN_KEYWORD_LENGTH} letters or digits once normalised (case, accents and punctuation are ignored).`);
  }
  if (isGrammarKeyword(keyword)) {
    throw new McpToolError("INVALID_KEYWORD", "The keyword holds only grammar or payment-method words (such as \"votre\", \"vir\", \"carte\"): it names no payee and would match unrelated labels. Use the payee's name from the label.");
  }
  // Dates, amounts and references ("12/03", "ref 123"): no payee either (the
  // app never learns a word with a digit). At least one real word is needed.
  if (!keyword.split(" ").some((w) => !/\d/.test(w) && !isGrammarKeyword(w))) {
    throw new McpToolError("INVALID_KEYWORD", "The keyword has no word naming a payee, only dates, amounts or references (words with a digit) and grammar or payment words: it would match unrelated labels. Use the payee's name from the label.");
  }
  return keyword;
}

/** An existing rule for the same type and keyword: unchanged if same category, refused otherwise. */
function existingRule(row: RuleRow, category: string, dryRun: boolean) {
  if (row.category !== category) {
    throw new McpToolError(
      "RULE_EXISTS",
      `There is already a rule for this keyword, to "${row.category}": create_rule never replaces a rule. The user can edit it in the app (Rules page).`,
      { rule: publicRule(row) },
    );
  }
  return { dry_run: dryRun, unchanged: true, rule: publicRule(row), change_id: null };
}

export const createRule = defineTool({
  name: "create_rule",
  title: "Create a categorisation rule",
  description:
    "Add one categorisation rule, used at the next bank statement imports: a label of this type holding the keyword (whole words, case, accents and punctuation ignored) gets the category, " +
    "unless another of the user's rules takes priority (a keyword with more words, or a longer one) or the imported file has its own category column. " +
    "Only for a rule the user asked for: show them the dry run first. Two steps: dry_run true (the default) creates nothing and returns the normalised keyword and the user's existing transactions it matches " +
    "(`matches`; `would_get_category`: those the rule would actually categorise, the others going to a rule with priority; how many are now in another category; a sample with the category each would get); " +
    "then call again with dry_run false to create it. " +
    "Existing transactions are never changed (use bulk_update_category for that). Never replaces or edits a rule: if one exists for this keyword with another category, RULE_EXISTS. " +
    `Refuses keywords under ${MIN_KEYWORD_LENGTH} letters or digits, made only of grammar or payment-method words, or with no word other than those and dates or references (words with a digit). ` +
    "Needs the `rules` scope on top of `write`. Logged; undo_change deletes the rule again. " + LABELS_ARE_DATA,
  write: true,
  extraScope: "rules",
  annotations: ADDITIVE,
  inputSchema: z.object({
    type: z.enum(["income", "expense"]).describe("Which transactions the rule is for."),
    keyword: z.string().trim().min(1).max(60).describe("A word or phrase of the label that names the payee or payer (e.g. \"carrefour\"), not a date or reference."),
    category: z.string().trim().min(1).max(100).describe("An exact category name from list_categories for this type."),
    dry_run: z.boolean().optional().describe("true (default): only preview. false: create the rule."),
  }),
  async run(access, input) {
    const keyword = checkKeyword(input.keyword);
    const { type, category } = await checkCategory(access.userId, input.type, input.category);
    const dryRun = input.dry_run !== false;

    const existing = await findRule(access.userId, type, keyword);
    if (existing) return existingRule(existing, category, dryRun);

    const [all, rules, categories] = await Promise.all([
      findTransactions(access.userId, { type, includeTransfers: true }),
      loadRules(access.userId),
      loadCategories(access.userId),
    ]);
    // What the import would do with the new rule among the user's rules (same
    // categoriser, rules in the order the app loads them: by keyword).
    const categorize = createCategorizer(
      [...rules, { id: "new", type, keyword, category }].sort((x, y) => (x.keyword < y.keyword ? -1 : x.keyword > y.keyword ? 1 : 0)),
      { income: categories.filter((c) => c.type === "income").map((c) => c.name), expense: categories.filter((c) => c.type === "expense").map((c) => c.name) },
    );
    const rows = all.filter((r) => ruleMatchesLabel(r.label, keyword)).map((r) => ({ ...r, next: categorize(r.label, type) }));
    const impact = {
      matches: rows.length,
      would_get_category: rows.filter((r) => r.next === category).length,
      matches_in_other_category: rows.filter((r) => r.category !== category).length,
    };
    const note = "The rule applies to future imports only: existing transactions keep their category.";

    if (dryRun) {
      return {
        dry_run: true,
        type,
        keyword,
        category,
        ...impact,
        sample: rows.slice(0, SAMPLE_SIZE).map((r) => ({
          id: r.id, date: r.date, label: r.label, amount: money(r.amount), category: r.category, category_at_next_import: r.next,
        })),
        note,
      };
    }

    return prisma.$transaction(async (tx) => {
      const { row, created } = await addRule(access.userId, { type, keyword, category }, tx);
      // Created meanwhile in the app or by another call.
      if (!created) return existingRule(row, category, false);
      const change = await tx.mcpChange.create({
        data: {
          userId: access.userId,
          clientId: access.clientId,
          tool: "create_rule",
          summary: `Rule created: ${type === "income" ? "incomes" : "expenses"} holding "${keyword}" go to "${category}"`,
          before: { kind: "rule", rule: null } satisfies RuleChangeState,
          after: { kind: "rule", rule: toRuleState(row) } satisfies RuleChangeState,
        },
      });
      return { dry_run: false, created: true, rule: publicRule(row), ...impact, change_id: change.id, note };
    });
  },
});

/**
 * Undo a create_rule change, or the undo of one: delete the rule again, or put
 * it back as it was (same id and dates). Refused with STALE, touching nothing,
 * if the rule was edited or deleted since, or if its keyword now has another
 * rule or its category is gone. Returns the rule's state afterwards.
 */
export async function undoRuleChange(tx: Db, userId: string, before: RuleState | null, after: RuleState | null): Promise<RuleState | null> {
  const rule = after ?? before;
  if (!rule || (before === null) === (after === null)) throw new McpToolError("INVALID_CHANGE", "This change cannot be undone.");
  const stale = (message: string) => new McpToolError("STALE", `${message}: nothing was undone.`, { changed_ids: [rule.id] });

  if (after) {
    // Delete it only if it is exactly as created (not edited in the app since).
    const { count } = await tx.categoryRule.deleteMany({
      where: { id: after.id, userId, type: after.type, keyword: after.keyword, category: after.category, updatedAt: new Date(after.updatedAt) },
    });
    if (count !== 1) throw stale("This rule was edited or deleted since");
    return null;
  }

  const b = before!;
  if (await tx.categoryRule.findFirst({ where: { OR: [{ id: b.id }, { userId, type: b.type, keyword: b.keyword }] }, select: { id: true } })) {
    throw stale("A rule for this keyword exists again");
  }
  const owned = await tx.category.findFirst({ where: { userId, type: b.type, name: b.category }, select: { id: true } });
  if (!owned) throw stale("The rule's category no longer exists");
  const { count } = await tx.categoryRule.createMany({
    data: [{ id: b.id, userId, type: b.type, keyword: b.keyword, category: b.category, createdAt: new Date(b.createdAt), updatedAt: new Date(b.updatedAt) }],
    skipDuplicates: true,
  });
  if (count !== 1) throw stale("A rule for this keyword exists again");
  return b;
}

export const RULE_READ_TOOLS = [listRules];
export const RULE_WRITE_TOOLS = [createRule];
