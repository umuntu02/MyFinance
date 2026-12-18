import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { callTool, toolsFor } from "@/lib/mcp/server";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { accessFor, call, consent, createClient, removeClients, seedFinances, type Seeded } from "./helpers/mcp";

// MCP write tools: preview then apply with a one-time token, the change log
// (exact values before and after), undo, and every refusal. No rule is ever
// created. Fictitious data only, on the *_test database.

type Preview = { dry_run: true; count: number; already_in_category: number; sample: { id: string; from_category: string }[]; preview_token: string | null; expires_at?: string };
type Applied = { dry_run: false; updated: number; change_id: string };
type Err = { error: { code: string; message: string; details?: Record<string, unknown> } };
type RowState = { id: string; category: string; updatedAt: string };

let alice: TestUser;
let bob: TestUser;
let big: TestUser;
let a: Seeded;
let clientId: string;

const writer = () => accessFor(alice.id, clientId, ["read", "write"]);
const reader = () => accessFor(alice.id, clientId, ["read"]);
const bobWriter = () => accessFor(bob.id, clientId, ["read", "write"]);

/** Category and updatedAt of every expense of a user, by id. */
async function expenseStates(userId: string): Promise<Record<string, RowState>> {
  const rows = await prisma.expense.findMany({ where: { userId }, select: { id: true, category: true, updatedAt: true } });
  return Object.fromEntries(rows.map((r) => [r.id, { id: r.id, category: r.category, updatedAt: r.updatedAt.toISOString() }]));
}

const ruleCount = () => prisma.categoryRule.count({ where: { userId: { in: [alice.id, bob.id, big.id] } } });

beforeAll(async () => {
  alice = await createTestUser("mcpwalice");
  bob = await createTestUser("mcpwbob");
  big = await createTestUser("mcpwbig");
  a = await seedFinances(alice);
  await seedFinances(bob);
  await seedFinances(big);
  clientId = await createClient();
  await consent(alice.id, clientId, ["read", "write"]);
  // 501 more expenses for `big`, all with one label.
  await prisma.expense.createMany({
    data: Array.from({ length: 501 }, (_, i) => ({
      userId: big.id, date: new Date("2026-12-10T00:00:00Z"), description: `CB MASSE FICTIVE ${i}`, category: "Other", amount: 1,
    })),
  });
});

afterEach(() => {
  delete process.env.MCP_READ_ONLY;
});

afterAll(async () => {
  await removeUsers([alice, bob, big]);
  await removeClients([clientId]);
  await prisma.$disconnect();
});

describe("who can write", () => {
  it("a read access sees no write tool and cannot call one", async () => {
    expect(toolsFor(reader()).some((t) => t.write)).toBe(false);
    const res = await call<Err>(reader(), "bulk_update_category", { type: "expense", ids: [a.rent], category: "Other" });
    expect(res.error.code).toBe("FORBIDDEN");
    expect((await call<Err>(reader(), "undo_change", { change_id: "x" })).error.code).toBe("FORBIDDEN");
  });

  it("a write access sees the write tools, annotated as destructive (create_rule only adds)", () => {
    const tools = toolsFor(writer());
    expect(tools.map((t) => t.name)).toEqual([
      "list_transactions", "get_summary", "list_categories", "list_accounts", "list_recent_changes", "list_rules", "list_internal_transfers",
      "bulk_update_category", "undo_change", "confirm_internal_transfer", "reject_internal_transfer", "undo_internal_transfer",
    ]);
    // create_rule also needs the `rules` scope.
    expect(toolsFor(accessFor(alice.id, clientId, ["read", "write", "rules"])).map((t) => t.name).at(-1)).toBe("create_rule");
    for (const t of tools.filter((x) => x.write)) {
      expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: t.name !== "create_rule" });
    }
  });

  it("MCP_READ_ONLY=true turns every write off, whatever the scopes", async () => {
    process.env.MCP_READ_ONLY = "true";
    expect(toolsFor(writer()).some((t) => t.write)).toBe(false);
    const before = await expenseStates(alice.id);
    const res = await callTool(writer(), "bulk_update_category", { type: "expense", ids: [a.rent], category: "Other", dry_run: false, preview_token: "x" });
    expect(res.isError).toBe(true);
    expect(JSON.parse(res.content[0].text).error.code).toBe("FORBIDDEN");
    expect((await call<Err>(writer(), "undo_change", { change_id: "x" })).error.code).toBe("FORBIDDEN");
    expect(await expenseStates(alice.id)).toEqual(before);
  });
});

describe("bulk_update_category", () => {
  it("previews without changing anything", async () => {
    const before = await expenseStates(alice.id);
    const changes = await prisma.mcpChange.count({ where: { userId: alice.id } });
    const res = await call<Preview>(writer(), "bulk_update_category", { type: "expense", search: "fictif", category: "Shopping" });
    expect(res.dry_run).toBe(true);
    // "fictif": rent, groceries and November's "CB NOVEMBRE FICTIF" (already
    // Shopping); the confirmed transfer leg is left out.
    expect(res.count).toBe(2);
    expect(res.already_in_category).toBe(1);
    expect(res.sample.map((r) => r.id)).toEqual([a.groceries, a.rent]);
    expect(res.preview_token).toBeTruthy();
    expect(new Date(res.expires_at!).getTime() - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    expect(await expenseStates(alice.id)).toEqual(before);
    expect(await prisma.mcpChange.count({ where: { userId: alice.id } })).toBe(changes);
  });

  it("applies the previewed change with its token, logs it, and creates no rule", async () => {
    const rules = await ruleCount();
    const before = await expenseStates(alice.id);
    const preview = await call<Preview>(writer(), "bulk_update_category", { type: "expense", ids: [a.rent, a.groceries], category: "Shopping" });
    expect(preview.count).toBe(2);
    const res = await call<Applied>(writer(), "bulk_update_category", {
      type: "expense", ids: [a.rent, a.groceries], category: "Shopping", dry_run: false, preview_token: preview.preview_token,
    });
    expect(res).toMatchObject({ dry_run: false, updated: 2 });
    const after = await expenseStates(alice.id);
    expect(after[a.rent].category).toBe("Shopping");
    expect(after[a.groceries].category).toBe("Shopping");
    expect(after[a.pending]).toEqual(before[a.pending]);

    const change = await prisma.mcpChange.findUniqueOrThrow({ where: { id: res.change_id } });
    expect(change).toMatchObject({ userId: alice.id, clientId, tool: "bulk_update_category", undoneAt: null });
    // Rows newest first, as previewed.
    expect(change.before).toEqual({ type: "expense", rows: [before[a.groceries], before[a.rent]] });
    expect(change.after).toEqual({ type: "expense", rows: [after[a.groceries], after[a.rent]] });
    expect(await ruleCount()).toBe(rules);

    // The token is single use.
    const again = await call<Err>(writer(), "bulk_update_category", {
      type: "expense", ids: [a.rent, a.groceries], category: "Shopping", dry_run: false, preview_token: preview.preview_token,
    });
    expect(again.error.code).toBe("PREVIEW_TOKEN_USED");

    // Put things back for the next tests.
    await call(writer(), "undo_change", { change_id: res.change_id });
  });

  it("refuses an expired token, another user's token, and a token for another selection", async () => {
    const input = { type: "expense", ids: [a.rent], category: "Shopping" };
    const p1 = await call<Preview>(writer(), "bulk_update_category", input);
    await prisma.mcpPreview.updateMany({ where: { userId: alice.id, usedAt: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await call<Err>(writer(), "bulk_update_category", { ...input, dry_run: false, preview_token: p1.preview_token })).error.code).toBe("PREVIEW_TOKEN_EXPIRED");

    const p2 = await call<Preview>(writer(), "bulk_update_category", input);
    expect((await call<Err>(bobWriter(), "bulk_update_category", { ...input, dry_run: false, preview_token: p2.preview_token })).error.code).toBe("INVALID_PREVIEW_TOKEN");
    expect((await call<Err>(writer(), "bulk_update_category", { ...input, category: "Transport", dry_run: false, preview_token: p2.preview_token })).error.code).toBe("PREVIEW_MISMATCH");
    expect((await call<Err>(writer(), "bulk_update_category", { ...input, ids: [a.rent, a.groceries], dry_run: false, preview_token: p2.preview_token })).error.code).toBe("PREVIEW_MISMATCH");
    expect((await call<Err>(writer(), "bulk_update_category", { ...input, dry_run: false })).error.code).toBe("PREVIEW_REQUIRED");
    expect((await call<Err>(writer(), "bulk_update_category", { ...input, dry_run: false, preview_token: "made-up" })).error.code).toBe("INVALID_PREVIEW_TOKEN");
    expect((await expenseStates(alice.id))[a.rent].category).toBe("Housing");
  });

  it("refuses when a row changed after the preview, and changes nothing", async () => {
    const input = { type: "expense", ids: [a.rent, a.groceries], category: "Shopping" };
    const preview = await call<Preview>(writer(), "bulk_update_category", input);
    await prisma.expense.update({ where: { id: a.groceries }, data: { amount: 121 } });
    const before = await expenseStates(alice.id);
    const res = await call<Err>(writer(), "bulk_update_category", { ...input, dry_run: false, preview_token: preview.preview_token });
    expect(res.error.code).toBe("STALE");
    expect(res.error.details).toEqual({ changed_ids: [a.groceries] });
    expect(await expenseStates(alice.id)).toEqual(before);
    await prisma.expense.update({ where: { id: a.groceries }, data: { amount: 120.4 } });
  });

  it("refuses more than 500 rows instead of truncating", async () => {
    const big500 = accessFor(big.id, clientId, ["read", "write"]);
    const res = await call<Err>(big500, "bulk_update_category", { type: "expense", search: "masse fictive", category: "Shopping" });
    expect(res.error.code).toBe("TOO_MANY_ROWS");
    expect(res.error.details).toEqual({ count: 501, max: 500 });
    expect(await prisma.mcpPreview.count({ where: { userId: big.id } })).toBe(0);
    // Narrowed ("… 1", "… 10" to "… 19", "… 100" to "… 199"), it passes.
    const ok = await call<Preview>(big500, "bulk_update_category", { type: "expense", search: "masse fictive 1", category: "Shopping" });
    expect(ok).toMatchObject({ dry_run: true, count: 111 });
    expect((await call<Err>(big500, "bulk_update_category", { type: "expense", ids: Array.from({ length: 501 }, (_, i) => `x${i}`), category: "Shopping" })).error.code).toBe("INVALID_INPUT");
  });

  it("refuses unknown categories, other users' ids and an empty selection", async () => {
    expect((await call<Err>(writer(), "bulk_update_category", { type: "expense", ids: [a.rent], category: "Nope" })).error.code).toBe("UNKNOWN_CATEGORY");
    expect((await call<Err>(writer(), "bulk_update_category", { type: "income", ids: [a.salary], category: "Housing" })).error.code).toBe("UNKNOWN_CATEGORY");
    const bobRows = await prisma.expense.findMany({ where: { userId: bob.id }, select: { id: true }, take: 1 });
    const res = await call<Err>(writer(), "bulk_update_category", { type: "expense", ids: [a.rent, bobRows[0].id], category: "Shopping" });
    expect(res.error.code).toBe("NOT_FOUND");
    expect(res.error.details).toEqual({ missing_ids: [bobRows[0].id] });
    expect((await call<Err>(writer(), "bulk_update_category", { type: "expense", category: "Shopping" })).error.code).toBe("INVALID_SELECTION");
    expect((await call<Err>(writer(), "bulk_update_category", { type: "expense", ids: [a.rent], search: "x", category: "Shopping" })).error.code).toBe("INVALID_SELECTION");
  });

  it("refuses a search with no letter or digit left, instead of selecting every row", async () => {
    for (const search of ["€", " - ", "スーパー", "超市"]) {
      expect((await call<Err>(writer(), "bulk_update_category", { type: "expense", search, category: "Shopping" })).error.code).toBe("INVALID_SEARCH");
    }
  });

  it("filters on the current category, and reports rows already in the target", async () => {
    const res = await call<Preview>(writer(), "bulk_update_category", { type: "expense", current_category: "Housing", category: "Shopping" });
    expect(res.count).toBe(1);
    expect(res.sample[0]).toMatchObject({ id: a.rent, from_category: "Housing" });
    const none = await call<Preview>(writer(), "bulk_update_category", { type: "expense", ids: [a.rent], category: "Housing" });
    expect(none).toMatchObject({ count: 0, already_in_category: 1, preview_token: null });
  });
});

describe("undo_change", () => {
  async function applyChange(ids: string[], category: string): Promise<string> {
    const preview = await call<Preview>(writer(), "bulk_update_category", { type: "expense", ids, category });
    const res = await call<Applied>(writer(), "bulk_update_category", { type: "expense", ids, category, dry_run: false, preview_token: preview.preview_token });
    return res.change_id;
  }

  it("puts back exactly the previous state, and is itself logged and undoable", async () => {
    const before = await expenseStates(alice.id);
    const changeId = await applyChange([a.rent, a.groceries], "Transport");
    const undone = await call<{ restored: number; change_id: string }>(writer(), "undo_change", { change_id: changeId });
    expect(undone.restored).toBe(2);
    // Category AND updatedAt are back to their exact values.
    expect(await expenseStates(alice.id)).toEqual(before);
    expect((await prisma.mcpChange.findUniqueOrThrow({ where: { id: changeId } })).undoneAt).not.toBeNull();
    expect((await call<Err>(writer(), "undo_change", { change_id: changeId })).error.code).toBe("ALREADY_UNDONE");

    const listed = await call<{ changes: { id: string; tool: string; undone: boolean }[] }>(writer(), "list_recent_changes", { limit: 2 });
    expect(listed.changes.map((c) => [c.id, c.tool, c.undone])).toEqual([[undone.change_id, "undo_change", false], [changeId, "bulk_update_category", true]]);

    // Undoing the undo redoes the change, which is then in force again:
    // no longer marked undone, and undoable itself.
    await call(writer(), "undo_change", { change_id: undone.change_id });
    expect((await expenseStates(alice.id))[a.rent].category).toBe("Transport");
    expect((await prisma.mcpChange.findUniqueOrThrow({ where: { id: changeId } })).undoneAt).toBeNull();
    const relisted = await call<{ changes: { id: string; undone: boolean }[] }>(writer(), "list_recent_changes", { limit: 3 });
    expect(relisted.changes.find((c) => c.id === changeId)?.undone).toBe(false);
    // Back to the start for the next tests, by undoing the original change.
    await call(writer(), "undo_change", { change_id: changeId });
    expect(await expenseStates(alice.id)).toEqual(before);
  });

  it("refuses, touching nothing, when a row was modified since", async () => {
    const changeId = await applyChange([a.rent, a.groceries], "Transport");
    // The user edits one of the two rows in the app afterwards.
    await prisma.expense.update({ where: { id: a.groceries }, data: { category: "Food & Dining" } });
    const before = await expenseStates(alice.id);
    const res = await call<Err>(writer(), "undo_change", { change_id: changeId });
    expect(res.error.code).toBe("STALE");
    expect(res.error.details).toEqual({ changed_ids: [a.groceries] });
    expect(await expenseStates(alice.id)).toEqual(before);
    expect((await prisma.mcpChange.findUniqueOrThrow({ where: { id: changeId } })).undoneAt).toBeNull();
    // Clean up by hand.
    await prisma.expense.update({ where: { id: a.rent }, data: { category: "Housing" } });
  });

  it("does not find another user's change", async () => {
    const changeId = await applyChange([a.rent], "Transport");
    expect((await call<Err>(bobWriter(), "undo_change", { change_id: changeId })).error.code).toBe("NOT_FOUND");
    expect((await expenseStates(alice.id))[a.rent].category).toBe("Transport");
    await call(writer(), "undo_change", { change_id: changeId });
  });

  it("no write tool ever created a categorisation rule", async () => {
    expect(await ruleCount()).toBe(0);
  });
});
