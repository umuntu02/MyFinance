import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { toolsFor } from "@/lib/mcp/server";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { accessFor, call, createClient, removeClients, seedFinances, type Seeded } from "./helpers/mcp";

// create_rule: preview first, adds exactly the rule asked (never replaces or
// edits one, never changes a transaction), logged and undoable (and the undo
// undoable), isolated between users. Fictitious data only, on the *_test
// database.

type Err = { error: { code: string; message: string; details?: Record<string, unknown> } };
type PublicRule = { id: string; type: string; keyword: string; category: string };
type Preview = {
  dry_run: true; type: string; keyword: string; category: string; matches: number; matches_in_other_category: number;
  would_get_category: number;
  sample: { id: string; date: string; label: string; amount: number; category: string; category_at_next_import: string | null }[]; note: string;
};
/** What create_rule answers with dry_run false: created, unchanged, or an error. */
type Result = { dry_run: boolean; created?: true; unchanged?: true; rule: PublicRule; matches?: number; change_id: string } & Err;
type Unchanged = { dry_run: boolean; unchanged: true; rule: PublicRule; change_id: null };
type Undone = { undone_change_id: string; restored: number; change_id: string };

let alice: TestUser;
let bob: TestUser;
let a: Seeded;
let clientId: string;

const writer = () => accessFor(alice.id, clientId, ["read", "write", "rules"]);
const writeOnly = () => accessFor(alice.id, clientId, ["read", "write"]);
const reader = () => accessFor(alice.id, clientId, ["read"]);
const bobWriter = () => accessFor(bob.id, clientId, ["read", "write", "rules"]);

const rulesOf = (userId: string) => prisma.categoryRule.findMany({ where: { userId }, orderBy: { keyword: "asc" } });
const changesOf = (userId: string) => prisma.mcpChange.count({ where: { userId } });
const expenseStates = (userId: string) =>
  prisma.expense.findMany({ where: { userId }, orderBy: { id: "asc" }, select: { id: true, category: true, updatedAt: true } });
const create = (input: Record<string, unknown>, access = writer()) => call<Result>(access, "create_rule", { dry_run: false, ...input });
const undo = (change_id: string, access = writer()) => call<Undone & Err>(access, "undo_change", { change_id });

beforeAll(async () => {
  alice = await createTestUser("mcprulealice");
  bob = await createTestUser("mcprulebob");
  a = await seedFinances(alice);
  await seedFinances(bob);
  clientId = await createClient();
  await prisma.categoryRule.create({ data: { userId: bob.id, type: "expense", keyword: "carrefour", category: "Shopping" } });
});

afterEach(async () => {
  delete process.env.MCP_READ_ONLY;
  await prisma.categoryRule.deleteMany({ where: { userId: alice.id } });
});

afterAll(async () => {
  await removeUsers([alice, bob]);
  await removeClients([clientId]);
  await prisma.$disconnect();
});

describe("who may create a rule", () => {
  it("a read access does not see create_rule and cannot call it", async () => {
    expect(toolsFor(reader()).map((t) => t.name)).not.toContain("create_rule");
    const res = await call<Err>(reader(), "create_rule", { type: "expense", keyword: "carrefour", category: "Food & Dining", dry_run: false });
    expect(res.error.code).toBe("FORBIDDEN");
    expect(await rulesOf(alice.id)).toEqual([]);
  });

  it("`write` alone is not enough: create_rule needs the `rules` scope", async () => {
    expect(toolsFor(writeOnly()).map((t) => t.name)).not.toContain("create_rule");
    const res = await create({ type: "expense", keyword: "carrefour", category: "Food & Dining" }, writeOnly());
    expect(res.error.code).toBe("FORBIDDEN");
    expect(res.error.message).toMatch(/`rules` scope/);
    expect(await rulesOf(alice.id)).toEqual([]);
  });

  it("MCP_READ_ONLY=true turns it off, whatever the scopes", async () => {
    process.env.MCP_READ_ONLY = "true";
    expect(toolsFor(writer()).map((t) => t.name)).not.toContain("create_rule");
    expect((await create({ type: "expense", keyword: "carrefour", category: "Food & Dining" })).error.code).toBe("FORBIDDEN");
    expect(await rulesOf(alice.id)).toEqual([]);
  });

  it("is annotated as an additive write", () => {
    const tool = toolsFor(writer()).find((t) => t.name === "create_rule")!;
    expect(tool.write).toBe(true);
    expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  });
});

describe("the dry run", () => {
  it("is the default: creates and logs nothing, and shows the user's own matching transactions", async () => {
    const changes = await changesOf(alice.id);
    const res = await call<Preview>(writer(), "create_rule", { type: "expense", keyword: "  CARREFOUR! ", category: "Food & Dining" });
    expect(res).toMatchObject({ dry_run: true, type: "expense", keyword: "carrefour", category: "Food & Dining", matches: 1, matches_in_other_category: 0 });
    // Bob has the same labels: they are not counted.
    expect(res.sample).toEqual([
      { id: a.groceries, date: "2026-12-05", label: "CB Carrefour Fictif 05/12", amount: 120.4, category: "Food & Dining", category_at_next_import: "Food & Dining" },
    ]);
    expect(res.would_get_category).toBe(1);
    expect(res.note).toMatch(/future imports only/);
    expect(await rulesOf(alice.id)).toEqual([]);
    expect(await changesOf(alice.id)).toBe(changes);
  });

  it("says which matches a rule with priority would take (more words, or a longer keyword)", async () => {
    await prisma.categoryRule.create({ data: { userId: alice.id, type: "expense", keyword: "carrefour fictif", category: "Shopping" } });
    const res = await call<Preview>(writer(), "create_rule", { type: "expense", keyword: "carrefour", category: "Food & Dining" });
    expect(res).toMatchObject({ matches: 1, would_get_category: 0, matches_in_other_category: 0 });
    expect(res.sample[0].category_at_next_import).toBe("Shopping");
    // A shorter keyword of one word loses to a longer one: "fictif" (6) vs "loyer" (5).
    await prisma.categoryRule.create({ data: { userId: alice.id, type: "expense", keyword: "fictif", category: "Other" } });
    const loyer = await call<Preview>(writer(), "create_rule", { type: "expense", keyword: "loyer", category: "Housing" });
    expect(loyer).toMatchObject({ matches: 1, would_get_category: 0 });
    expect(loyer.sample[0].category_at_next_import).toBe("Other");
  });

  it("matches whole words and phrases, and counts the matches now in another category", async () => {
    const res = await call<Preview>(writer(), "create_rule", { type: "expense", keyword: "Loyer fictif", category: "Shopping", dry_run: true });
    expect(res).toMatchObject({ keyword: "loyer fictif", matches: 1, matches_in_other_category: 1 });
    expect((await call<Preview>(writer(), "create_rule", { type: "expense", keyword: "carre", category: "Shopping" })).matches).toBe(0);
  });
});

describe("what is refused", () => {
  it("keywords too short, without letters, or only grammar or payment words", async () => {
    for (const keyword of ["ab", "a b", "!!!", " é ", "votre", "VIR", "de la", "carte paiement", "12/03", "2024", "ref 123"]) {
      const res = await create({ type: "expense", keyword, category: "Shopping" });
      expect(res.error?.code, keyword).toBe("INVALID_KEYWORD");
    }
    expect(await rulesOf(alice.id)).toEqual([]);
  });

  it("a category the user does not have for this type", async () => {
    expect((await create({ type: "expense", keyword: "carrefour", category: "Nope" })).error.code).toBe("UNKNOWN_CATEGORY");
    expect((await create({ type: "expense", keyword: "carrefour", category: "Salary" })).error.code).toBe("UNKNOWN_CATEGORY");
    expect((await create({ type: "income", keyword: "salaire", category: "Housing" })).error.code).toBe("UNKNOWN_CATEGORY");
    expect(await rulesOf(alice.id)).toEqual([]);
  });

  it("never replaces a rule: same category is unchanged, another one is RULE_EXISTS", async () => {
    const old = await prisma.categoryRule.create({ data: { userId: alice.id, type: "expense", keyword: "carrefour", category: "Shopping" } });
    const changes = await changesOf(alice.id);

    const same = await create({ type: "expense", keyword: "Carrefour", category: "Shopping" });
    expect(same).toMatchObject({ unchanged: true, change_id: null, rule: { id: old.id, keyword: "carrefour", category: "Shopping" } });
    const dry = await call<Unchanged>(writer(), "create_rule", { type: "expense", keyword: "carrefour", category: "Shopping" });
    expect(dry).toMatchObject({ dry_run: true, unchanged: true });

    const other = await create({ type: "expense", keyword: "carrefour", category: "Food & Dining" });
    expect(other.error.code).toBe("RULE_EXISTS");
    expect(other.error.details).toEqual({ rule: { id: old.id, type: "expense", keyword: "carrefour", category: "Shopping" } });

    expect(await rulesOf(alice.id)).toEqual([old]);
    expect(await changesOf(alice.id)).toBe(changes);
  });
});

describe("creating", () => {
  it("adds exactly that rule, changes no transaction, and logs it", async () => {
    const expenses = await expenseStates(alice.id);
    const res = await create({ type: "expense", keyword: "Carrefour Fictif", category: "Food & Dining" });
    expect(res).toMatchObject({ dry_run: false, created: true, matches: 1, rule: { type: "expense", keyword: "carrefour fictif", category: "Food & Dining" } });

    const rules = await rulesOf(alice.id);
    expect(rules.map((r) => [r.id, r.type, r.keyword, r.category])).toEqual([[res.rule.id, "expense", "carrefour fictif", "Food & Dining"]]);
    expect(await expenseStates(alice.id)).toEqual(expenses);

    const change = await prisma.mcpChange.findUniqueOrThrow({ where: { id: res.change_id } });
    expect(change).toMatchObject({ userId: alice.id, clientId, tool: "create_rule", undoneAt: null });
    expect(change.summary).toBe('Rule created: expenses holding "carrefour fictif" go to "Food & Dining"');
    expect(change.before).toEqual({ kind: "rule", rule: null });
    expect(change.after).toEqual({
      kind: "rule",
      rule: { id: rules[0].id, type: "expense", keyword: "carrefour fictif", category: "Food & Dining", createdAt: rules[0].createdAt.toISOString(), updatedAt: rules[0].updatedAt.toISOString() },
    });
  });

  it("is isolated: another user's rule for the same keyword is neither seen nor touched", async () => {
    const bobRules = await rulesOf(bob.id);
    const res = await create({ type: "expense", keyword: "carrefour", category: "Food & Dining" });
    expect(res.created).toBe(true);
    expect(await rulesOf(bob.id)).toEqual(bobRules);
    // Bob cannot undo Alice's change.
    expect((await undo(res.change_id, bobWriter())).error.code).toBe("NOT_FOUND");
    expect(await rulesOf(alice.id)).toHaveLength(1);
  });

  it("two calls at once create one rule and log one change", async () => {
    const changes = await changesOf(alice.id);
    const both = await Promise.all([1, 2].map(() => create({ type: "income", keyword: "salaire fictif", category: "Salary" })));
    expect(both.filter((r) => r.created).length).toBe(1);
    expect(both.filter((r) => r.unchanged).length).toBe(1);
    expect(await rulesOf(alice.id)).toHaveLength(1);
    expect(await changesOf(alice.id)).toBe(changes + 1);
  });

  it("two calls at once with different categories: one rule, the other is RULE_EXISTS", async () => {
    const changes = await changesOf(alice.id);
    const [x, y] = await Promise.all(["Salary", "Other"].map((category) => create({ type: "income", keyword: "prime fictive", category })));
    expect([x, y].filter((r) => r.created).length).toBe(1);
    expect([x, y].filter((r) => r.error?.code === "RULE_EXISTS").length).toBe(1);
    expect(await rulesOf(alice.id)).toHaveLength(1);
    expect(await changesOf(alice.id)).toBe(changes + 1);
  });
});

describe("undo", () => {
  it("deletes the rule; undoing the undo puts it back as it was; and again", async () => {
    const res = await create({ type: "expense", keyword: "carrefour", category: "Food & Dining" });
    const [rule] = await rulesOf(alice.id);

    const u1 = await undo(res.change_id);
    expect(u1).toMatchObject({ undone_change_id: res.change_id, restored: 1 });
    expect(await rulesOf(alice.id)).toEqual([]);
    expect((await prisma.mcpChange.findUniqueOrThrow({ where: { id: res.change_id } })).undoneAt).not.toBeNull();
    expect((await undo(res.change_id)).error.code).toBe("ALREADY_UNDONE");

    const u2 = await undo(u1.change_id);
    expect(u2.restored).toBe(1);
    expect(await rulesOf(alice.id)).toEqual([rule]); // same id, keyword, category and dates
    expect((await prisma.mcpChange.findUniqueOrThrow({ where: { id: res.change_id } })).undoneAt).toBeNull();

    // The original change is in force again: it can be undone again.
    expect((await undo(res.change_id)).restored).toBe(1);
    expect(await rulesOf(alice.id)).toEqual([]);
  });

  it("is STALE, touching nothing, if the rule was edited or deleted in the app since", async () => {
    const res = await create({ type: "expense", keyword: "carrefour", category: "Food & Dining" });
    const edited = await prisma.categoryRule.update({ where: { id: res.rule.id }, data: { category: "Shopping" } });
    const stale = await undo(res.change_id);
    expect(stale.error.code).toBe("STALE");
    expect(stale.error.details).toEqual({ changed_ids: [res.rule.id] });
    expect(await rulesOf(alice.id)).toEqual([edited]);
    expect((await prisma.mcpChange.findUniqueOrThrow({ where: { id: res.change_id } })).undoneAt).toBeNull();

    await prisma.categoryRule.delete({ where: { id: res.rule.id } });
    expect((await undo(res.change_id)).error.code).toBe("STALE");
    expect(await rulesOf(alice.id)).toEqual([]);
  });

  it("putting a rule back is STALE if its keyword has another rule now, or its category is gone", async () => {
    const res = await create({ type: "expense", keyword: "carrefour", category: "Food & Dining" });
    const u1 = await undo(res.change_id);
    const other = await prisma.categoryRule.create({ data: { userId: alice.id, type: "expense", keyword: "carrefour", category: "Shopping" } });
    expect((await undo(u1.change_id)).error.code).toBe("STALE");
    expect(await rulesOf(alice.id)).toEqual([other]);
    await prisma.categoryRule.delete({ where: { id: other.id } });

    // The category is gone (deleted in the app).
    const cat = await prisma.category.findFirstOrThrow({ where: { userId: alice.id, type: "expense", name: "Food & Dining" } });
    await prisma.category.update({ where: { id: cat.id }, data: { name: "Food renamed" } });
    try {
      expect((await undo(u1.change_id)).error.code).toBe("STALE");
      expect(await rulesOf(alice.id)).toEqual([]);
    } finally {
      await prisma.category.update({ where: { id: cat.id }, data: { name: "Food & Dining" } });
    }
    // Back as it was: the undo of the undo works.
    expect((await undo(u1.change_id)).restored).toBe(1);
    expect((await rulesOf(alice.id)).map((r) => r.id)).toEqual([res.rule.id]);
  });
});
