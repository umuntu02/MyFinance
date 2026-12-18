import { z } from "zod";

import { isGrammarKeyword, ruleMatchesLabel } from "@/lib/categorize";
import { loadCategories } from "@/lib/core/categories";
import { loadRules } from "@/lib/core/rules";
import { loadExpenses, loadIncomes } from "@/lib/core/transactions";
import { defineTool, READ_ONLY } from "./shared";

// ─────────────────────────────────────────────────────────────────────────────
// list_rules (scope `read`): the user's categorisation rules with what each
// one touches, to spot absurd rules. There is deliberately no tool that
// creates, changes or deletes a rule: the user does that in the app.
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
    "Built-in rules are not listed. Read only: rules can only be changed by the user in the app (Rules page).",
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

export const RULE_TOOLS = [listRules];
