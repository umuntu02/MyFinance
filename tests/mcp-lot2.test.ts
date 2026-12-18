import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { toolsFor } from "@/lib/mcp/server";
import { decideTransfer, removeTransfer } from "@/lib/core/transfers";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { accessFor, call, createClient, removeClients, seedFinances, type Seeded } from "./helpers/mcp";

// MCP lot 2: list_rules (read only, never a rule written), internal transfers
// (list, confirm, reject, forget), their change log and exact undo, and
// isolation between users. Fictitious data only, on the *_test database.

type Err = { error: { code: string; message: string; details?: Record<string, unknown> } };
type Rule = { id: string; type: string; keyword: string; category: string; matches: number; matches_in_other_category: number; warnings: string[] };
type Leg = { id: string; date: string; label: string; amount: number; account_id: string | null; account: string | null };
type Pair = { status: "proposed" | "confirmed" | "rejected"; transfer_id: string | null; date: string; amount: number; days_apart: number; expense: Leg; income: Leg };
type PairList = { currency: string; counts: { proposed: number; confirmed: number; rejected: number }; total_matching: number; items: Pair[]; next_offset: number | null };
type Decided = { transfer_id: string; status: string; previous_status?: string | null; unchanged: boolean; change_id: string | null };
type Undone = { undone_change_id: string; restored: number; change_id: string };

let alice: TestUser;
let bob: TestUser;
let a: Seeded;
let b: Seeded;
let clientId: string;
/** Alice's proposed pair (not decided yet). */
let pOut: string;
let pIn: string;

const writer = () => accessFor(alice.id, clientId, ["read", "write"]);
const reader = () => accessFor(alice.id, clientId, ["read"]);
const bobWriter = () => accessFor(bob.id, clientId, ["read", "write"]);

const day = (d: string) => new Date(`${d}T00:00:00.000Z`);
const rulesOf = (userId: string) => prisma.categoryRule.findMany({ where: { userId }, orderBy: { keyword: "asc" } });
const transferOf = (expenseId: string) => prisma.transfer.findUnique({ where: { expenseId } });
const iso = (t: { id: string; status: string; createdAt: Date; updatedAt: Date } | null) =>
  t && { id: t.id, status: t.status, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString() };

beforeAll(async () => {
  alice = await createTestUser("mcp2alice");
  bob = await createTestUser("mcp2bob");
  a = await seedFinances(alice);
  b = await seedFinances(bob);
  clientId = await createClient();
  pOut = (await prisma.expense.create({ data: { userId: alice.id, date: day("2026-12-10"), description: "VIR VERS EPARGNE FICTIVE", category: "Other", amount: 150 } })).id;
  pIn = (await prisma.income.create({ data: { userId: alice.id, date: day("2026-12-11"), source: "VIR RECU EPARGNE FICTIVE", category: "Other", amount: 150, accountId: a.livret } })).id;
  await prisma.categoryRule.createMany({
    data: [
      { userId: alice.id, type: "expense", keyword: "carrefour", category: "Food & Dining" },
      { userId: alice.id, type: "expense", keyword: "votre", category: "Shopping" },
      { userId: alice.id, type: "expense", keyword: "fictif", category: "Shopping" },
      { userId: alice.id, type: "expense", keyword: "inconnue", category: "Gone" },
      { userId: alice.id, type: "income", keyword: "salaire", category: "Salary" },
      { userId: bob.id, type: "expense", keyword: "bobrule", category: "Shopping" },
    ],
  });
});

afterEach(() => {
  delete process.env.MCP_READ_ONLY;
});

afterAll(async () => {
  await removeUsers([alice, bob]);
  await removeClients([clientId]);
  await prisma.$disconnect();
});

describe("who sees what", () => {
  it("a read access gets list_rules and list_internal_transfers, and no transfer write", async () => {
    const names = toolsFor(reader()).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["list_rules", "list_internal_transfers"]));
    for (const w of ["confirm_internal_transfer", "reject_internal_transfer", "undo_internal_transfer"]) {
      expect(names).not.toContain(w);
      expect((await call<Err>(reader(), w, { expense_id: pOut, income_id: pIn, transfer_id: "x" })).error.code).toBe("FORBIDDEN");
    }
  });

  it("annotates every tool, and MCP_READ_ONLY=true hides the transfer writes", () => {
    const tools = toolsFor(writer());
    for (const t of tools) expect(t.annotations.readOnlyHint).toBe(!t.write);
    for (const t of tools.filter((x) => x.write)) expect(t.annotations.destructiveHint).toBe(t.name !== "create_rule");
    process.env.MCP_READ_ONLY = "true";
    expect(toolsFor(writer()).some((t) => t.write)).toBe(false);
  });

  it("no tool changes or deletes a categorisation rule; only create_rule adds one, with the `rules` scope", () => {
    expect(toolsFor(writer()).map((t) => t.name).filter((n) => /rule/.test(n))).toEqual(["list_rules"]);
    const all = toolsFor(accessFor(alice.id, clientId, ["read", "write", "rules"])).map((t) => t.name);
    expect(all.filter((n) => /rule/.test(n))).toEqual(["list_rules", "create_rule"]);
  });
});

describe("list_rules", () => {
  it("counts what each rule touches and flags the absurd ones", async () => {
    const res = await call<{ total: number; rules: Rule[] }>(reader(), "list_rules");
    const by = Object.fromEntries(res.rules.map((r) => [r.keyword, r]));
    expect(res.total).toBe(5);
    expect(by.carrefour).toMatchObject({ type: "expense", category: "Food & Dining", matches: 1, matches_in_other_category: 0, warnings: [] });
    expect(by.votre.warnings).toEqual(["grammar_word", "matches_nothing"]);
    // "fictif" is in 4 expense labels (rent, transfer out, groceries, November), 3 of them elsewhere than Shopping.
    expect(by.fictif).toMatchObject({ matches: 4, matches_in_other_category: 3, warnings: ["mostly_other_category"] });
    expect(by.inconnue.warnings).toEqual(["unknown_category", "matches_nothing"]);
    // Income rules look at income labels only ("VIR SALAIRE FICTIF").
    expect(by.salaire).toMatchObject({ type: "income", matches: 1, warnings: [] });
    // Most suspicious first.
    expect(res.rules[res.rules.length - 1].warnings).toEqual([]);
    expect(res.rules[0].warnings.length).toBe(2);
  });

  it("filters by type and on suspicious rules, and shows only the user's own", async () => {
    expect((await call<{ rules: Rule[] }>(reader(), "list_rules", { type: "income" })).rules.map((r) => r.keyword)).toEqual(["salaire"]);
    const suspicious = (await call<{ rules: Rule[] }>(reader(), "list_rules", { suspicious_only: true })).rules.map((r) => r.keyword).sort();
    expect(suspicious).toEqual(["fictif", "inconnue", "votre"]);
    expect((await call<{ rules: Rule[] }>(bobWriter(), "list_rules")).rules.map((r) => r.keyword)).toEqual(["bobrule"]);
  });
});

describe("list_internal_transfers", () => {
  it("lists proposed, confirmed and rejected pairs with both legs, as the Transfers page does", async () => {
    const res = await call<PairList>(reader(), "list_internal_transfers");
    expect(res.currency).toBe("EUR");
    expect(res.counts).toEqual({ proposed: 1, confirmed: 1, rejected: 1 });
    const proposed = res.items.find((p) => p.status === "proposed")!;
    expect(proposed).toMatchObject({
      transfer_id: null, date: "2026-12-10", amount: 150, days_apart: 1,
      expense: { id: pOut, label: "VIR VERS EPARGNE FICTIVE", account_id: a.main, account: "Compte fictif" },
      income: { id: pIn, date: "2026-12-11", account_id: a.livret, account: "Livret fictif" },
    });
    const confirmed = res.items.find((p) => p.status === "confirmed")!;
    expect(confirmed).toMatchObject({ expense: { id: a.transferOut }, income: { id: a.transferIn }, amount: 200 });
    expect(confirmed.transfer_id).toBe((await transferOf(a.transferOut))!.id);
    expect(res.items.find((p) => p.status === "rejected")).toMatchObject({ expense: { id: a.dismissedOut }, income: { id: a.dismissedIn } });
  });

  it("filters by status and period, pages without truncating silently, and isolates users", async () => {
    expect((await call<PairList>(reader(), "list_internal_transfers", { status: "proposed" })).items.map((p) => p.expense.id)).toEqual([pOut]);
    const early = await call<PairList>(reader(), "list_internal_transfers", { to: "2026-12-06" });
    expect(early.items.map((p) => p.status)).toEqual(["confirmed"]);
    expect(early.counts).toEqual({ proposed: 0, confirmed: 1, rejected: 0 });
    const page1 = await call<PairList>(reader(), "list_internal_transfers", { limit: 2 });
    expect(page1).toMatchObject({ total_matching: 3, next_offset: 2 });
    const page2 = await call<PairList>(reader(), "list_internal_transfers", { limit: 2, offset: 2 });
    expect(page2.next_offset).toBeNull();
    expect(new Set([...page1.items, ...page2.items].map((p) => p.expense.id)).size).toBe(3);
    expect((await call<Err>(reader(), "list_internal_transfers", { from: "2026-12-10", to: "2026-12-01" })).error.code).toBe("INVALID_PERIOD");
    const bobs = await call<PairList>(bobWriter(), "list_internal_transfers");
    expect(bobs.items.every((p) => p.expense.id !== pOut && p.expense.id !== a.transferOut)).toBe(true);
  });
});

describe("confirm / reject / forget", () => {
  it("confirms a proposed pair, logs it, leaves it out of the totals, and undo_change puts it back exactly", async () => {
    const res = await call<Decided>(writer(), "confirm_internal_transfer", { expense_id: pOut, income_id: pIn });
    expect(res).toMatchObject({ status: "confirmed", previous_status: null, unchanged: false });
    const row = await transferOf(pOut);
    expect(row).toMatchObject({ id: res.transfer_id, status: "confirmed", incomeId: pIn, userId: alice.id });
    const change = await prisma.mcpChange.findUniqueOrThrow({ where: { id: res.change_id! } });
    expect(change).toMatchObject({ tool: "confirm_internal_transfer", clientId, userId: alice.id });
    expect(change.before).toEqual({ kind: "transfer", transfer: null });
    expect((change.after as { transfer: { id: string; updatedAt: string } }).transfer).toMatchObject({ id: row!.id, updatedAt: row!.updatedAt.toISOString() });
    // No bank label in the change summary.
    expect(change.summary).not.toMatch(/EPARGNE/i);
    // A confirmed transfer leaves list_transactions' default view.
    const listed = await call<{ items: { id: string }[] }>(writer(), "list_transactions", { search: "epargne fictive" });
    expect(listed.items).toEqual([]);
    // Confirming again changes and logs nothing.
    expect(await call<Decided>(writer(), "confirm_internal_transfer", { expense_id: pOut, income_id: pIn })).toMatchObject({ unchanged: true, change_id: null });

    const undone = await call<Undone>(writer(), "undo_change", { change_id: res.change_id });
    expect(undone.restored).toBe(1);
    expect(await transferOf(pOut)).toBeNull();
    expect((await call<PairList>(writer(), "list_internal_transfers", { status: "proposed" })).items.map((p) => p.expense.id)).toEqual([pOut]);

    // Undoing the undo puts the very same decision back (same id and dates).
    await call<Undone>(writer(), "undo_change", { change_id: undone.change_id });
    expect(iso(await transferOf(pOut))).toEqual(iso(row));
    expect((await prisma.mcpChange.findUniqueOrThrow({ where: { id: res.change_id! } })).undoneAt).toBeNull();
    // Back to proposed for the next tests.
    await call<Undone>(writer(), "undo_change", { change_id: res.change_id });
    expect(await transferOf(pOut)).toBeNull();
  });

  it("rejects a confirmed pair, and undo restores the confirmation with its exact dates", async () => {
    const before = await transferOf(a.transferOut);
    const res = await call<Decided>(writer(), "reject_internal_transfer", { expense_id: a.transferOut, income_id: a.transferIn });
    expect(res).toMatchObject({ status: "rejected", previous_status: "confirmed", transfer_id: before!.id });
    expect((await transferOf(a.transferOut))!.status).toBe("dismissed");
    await call<Undone>(writer(), "undo_change", { change_id: res.change_id });
    expect(iso(await transferOf(a.transferOut))).toEqual(iso(before));
  });

  it("forgets a decision with undo_internal_transfer, and undo_change re-creates it as it was", async () => {
    const before = await transferOf(a.transferOut);
    const res = await call<{ transfer_id: string; forgotten_status: string; change_id: string }>(writer(), "undo_internal_transfer", { transfer_id: before!.id });
    expect(res).toMatchObject({ transfer_id: before!.id, forgotten_status: "confirmed" });
    expect(await transferOf(a.transferOut)).toBeNull();
    const change = await prisma.mcpChange.findUniqueOrThrow({ where: { id: res.change_id } });
    expect(change.after).toEqual({ kind: "transfer", transfer: null });
    await call<Undone>(writer(), "undo_change", { change_id: res.change_id });
    expect(iso(await transferOf(a.transferOut))).toEqual(iso(before));
  });

  it("refuses different amounts, a leg already paired, unknown or other users' ids", async () => {
    expect((await call<Err>(writer(), "confirm_internal_transfer", { expense_id: a.rent, income_id: a.salary })).error.code).toBe("AMOUNT_MISMATCH");
    // The confirmed income leg (200) cannot join another expense of 200.
    const other = (await prisma.expense.create({ data: { userId: alice.id, date: day("2026-12-06"), description: "VIR AUTRE FICTIF", category: "Other", amount: 200 } })).id;
    expect((await call<Err>(writer(), "confirm_internal_transfer", { expense_id: other, income_id: a.transferIn })).error.code).toBe("ALREADY_LINKED");
    expect((await call<Err>(writer(), "reject_internal_transfer", { expense_id: b.transferOut, income_id: pIn })).error.code).toBe("NOT_FOUND");
    expect((await call<Err>(writer(), "confirm_internal_transfer", { expense_id: "nope", income_id: pIn })).error.code).toBe("NOT_FOUND");
    const bobTransfer = await transferOf(b.transferOut);
    expect((await call<Err>(writer(), "undo_internal_transfer", { transfer_id: bobTransfer!.id })).error.code).toBe("NOT_FOUND");
    expect(await transferOf(b.transferOut)).not.toBeNull();
    // Nothing was logged for refused calls.
    expect(await prisma.mcpChange.count({ where: { userId: bob.id } })).toBe(0);
    await prisma.expense.delete({ where: { id: other } });
  });

  it("undo is refused, touching nothing, when the pair was decided again since", async () => {
    // Confirmed through MCP, then the user forgets it in the app.
    const res = await call<Decided>(writer(), "confirm_internal_transfer", { expense_id: pOut, income_id: pIn });
    await removeTransfer(alice.id, res.transfer_id);
    const stale = await call<Err>(writer(), "undo_change", { change_id: res.change_id });
    expect(stale.error.code).toBe("STALE");
    expect(await transferOf(pOut)).toBeNull();
    expect((await prisma.mcpChange.findUniqueOrThrow({ where: { id: res.change_id! } })).undoneAt).toBeNull();

    // Forgotten through MCP, then the user re-decides it in the app.
    await decideTransfer(alice.id, { expenseId: pOut, incomeId: pIn }, "confirmed");
    const forgot = await call<{ transfer_id: string; change_id: string }>(writer(), "undo_internal_transfer", { transfer_id: (await transferOf(pOut))!.id });
    await decideTransfer(alice.id, { expenseId: pOut, incomeId: pIn }, "dismissed");
    const now = await transferOf(pOut);
    expect((await call<Err>(writer(), "undo_change", { change_id: forgot.change_id })).error.code).toBe("STALE");
    expect(iso(await transferOf(pOut))).toEqual(iso(now));
    await removeTransfer(alice.id, now!.id);
  });

  it("undo never brings back a confirmed pair whose amounts now differ", async () => {
    const res = await call<Decided>(writer(), "confirm_internal_transfer", { expense_id: pOut, income_id: pIn });
    const forgot = await call<{ change_id: string }>(writer(), "undo_internal_transfer", { transfer_id: res.transfer_id });
    await prisma.expense.update({ where: { id: pOut }, data: { amount: 151 } });
    expect((await call<Err>(writer(), "undo_change", { change_id: forgot.change_id })).error.code).toBe("STALE");
    expect(await transferOf(pOut)).toBeNull();
    await prisma.expense.update({ where: { id: pOut }, data: { amount: 150 } });
  });

  it("does not let another user undo the change", async () => {
    const res = await call<Decided>(writer(), "confirm_internal_transfer", { expense_id: pOut, income_id: pIn });
    expect((await call<Err>(bobWriter(), "undo_change", { change_id: res.change_id })).error.code).toBe("NOT_FOUND");
    expect(await transferOf(pOut)).not.toBeNull();
    await call(writer(), "undo_change", { change_id: res.change_id });
  });
});

describe("rules are never written", () => {
  it("left every categorisation rule as it was", async () => {
    expect((await rulesOf(alice.id)).map((r) => r.keyword)).toEqual(["carrefour", "fictif", "inconnue", "salaire", "votre"]);
    expect((await rulesOf(bob.id)).map((r) => r.keyword)).toEqual(["bobrule"]);
  });
});
