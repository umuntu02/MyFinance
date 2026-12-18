import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { parisToday, endOfMonth } from "@/lib/dates";
import { accountBalance } from "@/lib/forecast";
import { expenseByCategory, incomeByCategory, netSavings, savingsRate, totalExpenses, totalIncome } from "@/lib/selectors";
import { findTransactions, loadExpenses, loadIncomes } from "@/lib/core/transactions";
import { loadAccounts } from "@/lib/core/accounts";
import { toolsFor } from "@/lib/mcp/server";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { accessFor, call, createClient, removeClients, seedFinances, type Seeded } from "./helpers/mcp";

// MCP read tools: right rows and figures (the same as the app's selectors),
// filters, pagination, and isolation between two users. Fictitious data only,
// on the *_test database.

type Tx = { id: string; type: string; date: string; label: string; amount: number; category: string; account_id: string | null; account: string | null; status: string; transfer_status: string | null };
type List = { currency: string; total_matching: number; items: Tx[]; next_cursor: string | null };
type Err = { error: { code: string; message: string } };

let alice: TestUser;
let bob: TestUser;
let a: Seeded;
let b: Seeded;
let clientId: string;
const dec = { from: "2026-12-01", to: "2026-12-31" };

beforeAll(async () => {
  alice = await createTestUser("mcpalice");
  bob = await createTestUser("mcpbob");
  a = await seedFinances(alice);
  b = await seedFinances(bob);
  clientId = await createClient();
});

afterAll(async () => {
  await removeUsers([alice, bob]);
  await removeClients([clientId]);
  await prisma.$disconnect();
});

const asAlice = () => accessFor(alice.id, clientId);
const asBob = () => accessFor(bob.id, clientId);

describe("list_transactions", () => {
  it("lists every row but confirmed transfers, newest first, with the currency", async () => {
    const res = await call<List>(asAlice(), "list_transactions");
    expect(res.currency).toBe("EUR");
    expect(res.total_matching).toBe(7);
    expect(res.items.map((t) => t.id)).not.toContain(a.transferOut);
    expect(res.items.map((t) => t.id)).not.toContain(a.transferIn);
    const dates = res.items.map((t) => t.date);
    expect([...dates].sort().reverse()).toEqual(dates);
    const rent = res.items.find((t) => t.id === a.rent)!;
    expect(rent).toEqual({
      id: a.rent, type: "expense", date: "2026-12-03", label: "PRLV LOYER FICTIF", amount: 850, category: "Housing",
      account_id: a.main, account: "Compte fictif", status: "paid", transfer_status: null,
    });
    expect(res.items.find((t) => t.id === a.dismissedOut)?.transfer_status).toBe("dismissed");
    expect(res.items.find((t) => t.id === a.pending)?.status).toBe("pending");
    expect(res.next_cursor).toBeNull();
  });

  it("includes confirmed transfers on request", async () => {
    const res = await call<List>(asAlice(), "list_transactions", { include_transfers: true });
    expect(res.total_matching).toBe(9);
    const leg = res.items.find((t) => t.id === a.transferIn)!;
    expect(leg).toMatchObject({ transfer_status: "confirmed", account_id: a.livret, account: "Livret fictif" });
  });

  it("filters by type, period, account, category, amount, status and normalised text", async () => {
    const ids = async (input: object) => (await call<List>(asAlice(), "list_transactions", input)).items.map((t) => t.id).sort();
    expect(await ids({ type: "income" })).toEqual([a.salary, a.dismissedIn].sort());
    expect(await ids({ from: "2026-11-01", to: "2026-11-30" })).toHaveLength(1);
    expect(await ids({ ...dec, type: "expense" })).toEqual([a.rent, a.groceries, a.pending, a.dismissedOut].sort());
    expect(await ids({ account_id: a.livret })).toEqual([]);
    expect(await ids({ account_id: a.livret, include_transfers: true })).toEqual([a.transferIn]);
    expect(await ids({ account_id: a.main, type: "income" })).toEqual([a.salary, a.dismissedIn].sort());
    expect(await ids({ category: "Housing" })).toEqual([a.rent]);
    expect(await ids({ min_amount: 100, max_amount: 900 })).toEqual([a.rent, a.groceries].sort());
    expect(await ids({ status: "pending" })).toEqual([a.pending]);
    expect(await ids({ status: "paid", type: "expense", ...dec })).toEqual([a.rent, a.groceries, a.dismissedOut].sort());
    expect(await ids({ search: "carrefour" })).toEqual([a.groceries]);
    expect(await ids({ search: "À PAYER" })).toEqual([a.pending]);
  });

  it("refuses a search with no letter or digit left, and the core never widens it to every row", async () => {
    for (const search of ["€", "***", "スーパー"]) {
      expect((await call<Err>(asAlice(), "list_transactions", { search })).error.code).toBe("INVALID_SEARCH");
      expect(await findTransactions(alice.id, { type: "all", search, includeTransfers: true })).toEqual([]);
    }
  });

  it("pages with a cursor, without gaps or doubles", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res: List = await call<List>(asAlice(), "list_transactions", { limit: 3, ...(cursor ? { cursor } : {}) });
      seen.push(...res.items.map((t) => t.id));
      cursor = res.next_cursor ?? undefined;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect(seen).toEqual((await call<List>(asAlice(), "list_transactions")).items.map((t) => t.id));
  });

  it("refuses bad input with a clear code", async () => {
    expect((await call<Err>(asAlice(), "list_transactions", { limit: 101 })).error.code).toBe("INVALID_INPUT");
    expect((await call<Err>(asAlice(), "list_transactions", { from: "2026-02-30" })).error.code).toBe("INVALID_INPUT");
    expect((await call<Err>(asAlice(), "list_transactions", { from: "2026-12-31", to: "2026-12-01" })).error.code).toBe("INVALID_PERIOD");
    expect((await call<Err>(asAlice(), "list_transactions", { cursor: "nope" })).error.code).toBe("INVALID_CURSOR");
  });
});

describe("get_summary", () => {
  it("gives the same figures as the app's selectors", async () => {
    const incomes = (await loadIncomes(alice.id)).filter((i) => i.date >= dec.from && i.date <= dec.to);
    const expenses = (await loadExpenses(alice.id)).filter((e) => e.date >= dec.from && e.date <= dec.to);
    const res = await call<Record<string, unknown>>(asAlice(), "get_summary", dec);
    const round = (n: number) => Math.round(n * 100) / 100;
    expect(res).toMatchObject({
      currency: "EUR",
      period: { ...dec, months: 1 },
      income: round(totalIncome(incomes)),
      expenses: round(totalExpenses(expenses)),
      net_savings: round(netSavings(incomes, expenses)),
      savings_rate: round(savingsRate(incomes, expenses)),
    });
    // Transfers and the pending expense are not counted.
    expect(res.income).toBe(3040);
    expect(res.expenses).toBe(1010.4);
    expect(res.net_savings).toBe(2029.6);
    const byCat = res.expenses_by_category as { category: string; total: number; count: number }[];
    expect(byCat).toEqual(
      expenseByCategory(expenses).map((c) => ({ category: c.name, total: round(c.total), count: c.recordCount })).sort((x, y) => y.total - x.total),
    );
    expect(res.income_by_category).toEqual(
      incomeByCategory(incomes).map((c) => ({ category: c.name, total: round(c.total), count: c.recordCount })).sort((x, y) => y.total - x.total),
    );
  });

  it("reports the budget used by category and overall", async () => {
    const res = await call<{ budget: object; budget_by_category: object[] }>(asAlice(), "get_summary", dec);
    expect(res.budget).toEqual({ budget: 2000, used: 1010.4, percent: 50.52, status: "ok" });
    expect(res.budget_by_category).toEqual([
      { category: "Housing", budget: 800, used: 850, percent: 106.25, status: "over" },
      { category: "Food & Dining", budget: 300, used: 120.4, percent: 40.13, status: "ok" },
    ]);
    // Budgets are monthly: two months touched, twice the budget.
    const two = await call<{ budget_by_category: { category: string; budget: number }[] }>(asAlice(), "get_summary", { from: "2026-11-01", to: "2026-12-31" });
    expect(two.budget_by_category.find((c) => c.category === "Housing")?.budget).toBe(1600);
  });

  it("can be limited to one account", async () => {
    const res = await call<Record<string, number>>(asAlice(), "get_summary", { ...dec, account_id: a.livret });
    // The livret only holds a confirmed transfer leg: nothing counted.
    expect(res).toMatchObject({ income: 0, expenses: 0, net_savings: 0, savings_rate: 0 });
  });

  it("defaults to the current month in Paris", async () => {
    const res = await call<{ period: { from: string; to: string } }>(asAlice(), "get_summary");
    const today = parisToday();
    expect(res.period).toMatchObject({ from: `${today.slice(0, 7)}-01`, to: endOfMonth(today) });
  });
});

describe("list_categories and list_accounts", () => {
  it("lists categories with budget and number of transactions", async () => {
    const res = await call<{ categories: { name: string; type: string; icon: string; monthly_budget: number | null; transaction_count: number }[] }>(
      asAlice(), "list_categories", { type: "expense" },
    );
    expect(res.categories.every((c) => c.type === "expense")).toBe(true);
    expect(res.categories.find((c) => c.name === "Housing")).toMatchObject({ monthly_budget: 800, transaction_count: 1 });
    expect(res.categories.find((c) => c.name === "Other")).toMatchObject({ monthly_budget: null, transaction_count: 2 });
    expect(res.categories.find((c) => c.name === "Housing")?.icon).toBeTruthy();
  });

  it("gives each account's current balance as the app computes it", async () => {
    const res = await call<{ currency: string; accounts: { id: string; name: string; is_main: boolean; balance: number; entered_balance: number; entered_balance_date: string }[] }>(asAlice(), "list_accounts");
    const [incomes, expenses, accounts] = await Promise.all([loadIncomes(alice.id), loadExpenses(alice.id), loadAccounts(alice.id)]);
    expect(res.accounts).toEqual(
      accounts.map((acc) => ({
        id: acc.id, name: acc.name, is_main: acc.isMain, balance: accountBalance(acc, incomes, expenses),
        entered_balance: acc.balance, entered_balance_date: acc.balanceDate,
      })),
    );
    expect(res.accounts.map((x) => [x.name, x.balance])).toEqual([["Compte fictif", 2829.6], ["Livret fictif", 700]]);
  });
});

describe("list_recent_changes", () => {
  it("lists the user's MCP changes, newest first, marked undone or not", async () => {
    const other = await createClient("Autre assistant");
    try {
      await prisma.mcpChange.create({ data: { userId: alice.id, clientId, tool: "bulk_update_category", summary: "first", before: [], after: [], createdAt: new Date("2026-12-10T10:00:00Z"), undoneAt: new Date("2026-12-10T11:00:00Z") } });
      await prisma.mcpChange.create({ data: { userId: alice.id, clientId: other, tool: "bulk_update_category", summary: "second", before: [], after: [], createdAt: new Date("2026-12-11T10:00:00Z") } });
      const res = await call<{ changes: { summary: string; undone: boolean; client: string; by_this_client: boolean; created_at: string }[] }>(asAlice(), "list_recent_changes");
      expect(res.changes.map((c) => [c.summary, c.undone, c.client, c.by_this_client])).toEqual([
        ["second", false, "Autre assistant", false],
        ["first", true, "Assistant fictif", true],
      ]);
      expect((await call<{ changes: unknown[] }>(asAlice(), "list_recent_changes", { limit: 1 })).changes).toHaveLength(1);
    } finally {
      await removeClients([other]);
    }
  });
});

describe("isolation between users", () => {
  it("Bob sees only his own rows, totals, accounts and changes", async () => {
    const list = await call<List>(asBob(), "list_transactions", { include_transfers: true });
    const aliceIds = new Set(Object.values(a));
    expect(list.items.length).toBe(9);
    expect(list.items.some((t) => aliceIds.has(t.id))).toBe(false);
    const accounts = await call<{ accounts: { id: string }[] }>(asBob(), "list_accounts");
    expect(accounts.accounts.map((x) => x.id).sort()).toEqual([b.main, b.livret].sort());
    expect((await call<{ changes: unknown[] }>(asBob(), "list_recent_changes")).changes).toEqual([]);
  });

  it("an id of Alice's is not found for Bob", async () => {
    expect((await call<List>(asBob(), "list_transactions", { account_id: a.main })).items).toEqual([]);
    expect((await call<Err>(asBob(), "get_summary", { account_id: a.livret })).error.code).toBe("NOT_FOUND");
  });
});

describe("read access", () => {
  it("sees only read tools", () => {
    expect(toolsFor(asAlice()).map((t) => t.name)).toEqual(["list_transactions", "get_summary", "list_categories", "list_accounts", "list_recent_changes", "list_rules", "list_internal_transfers"]);
    expect(toolsFor(asAlice()).every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint)).toBe(true);
  });
});
