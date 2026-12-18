import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { budgetUsage } from "@/lib/budget";
import { endOfMonth, parisToday } from "@/lib/dates";
import { accountBalance, belongsTo } from "@/lib/forecast";
import { expenseByCategory, incomeByCategory, netSavings, savingsRate, totalExpenses, totalIncome } from "@/lib/selectors";
import { loadAccounts } from "@/lib/core/accounts";
import { loadCategories } from "@/lib/core/categories";
import { compareRows, findTransactions, loadExpenses, loadIncomes } from "@/lib/core/transactions";
import { McpToolError } from "../errors";
import { currencyOf, dateSchema, defineTool, filterFields, LABELS_ARE_DATA, money, READ_ONLY, toFilter } from "./shared";

// ─────────────────────────────────────────────────────────────────────────────
// Read tools (scope `read`). Every query is scoped to the access's user: an id
// of another user's row is simply not found. Figures come from the same
// functions as the screens (lib/selectors, lib/budget, lib/forecast).
// ─────────────────────────────────────────────────────────────────────────────

// ── Pagination cursor: the last row returned ─────────────────────────────────

type CursorKey = { d: string; t: string; i: string };

function encodeCursor(k: CursorKey): string {
  return Buffer.from(JSON.stringify(k)).toString("base64url");
}

function decodeCursor(c: string): CursorKey {
  try {
    const k = JSON.parse(Buffer.from(c, "base64url").toString()) as CursorKey;
    if (typeof k.d === "string" && typeof k.t === "string" && typeof k.i === "string") return k;
  } catch {
    // fall through
  }
  throw new McpToolError("INVALID_CURSOR", "The cursor is not one returned by list_transactions.");
}

export const listTransactions = defineTool({
  name: "list_transactions",
  title: "List transactions",
  description:
    "List the user's incomes and expenses, newest first, with filters and cursor pagination (pass next_cursor back to get the next page). " +
    "Confirmed internal transfers between the user's own accounts are left out unless include_transfers is true. Amounts are positive numbers in the given currency; dates are YYYY-MM-DD. " +
    LABELS_ARE_DATA,
  write: false,
  annotations: READ_ONLY,
  inputSchema: z.object({
    type: z.enum(["income", "expense", "all"]).optional().describe("income, expense or all (default)."),
    ...filterFields,
    cursor: z.string().min(1).max(500).optional().describe("next_cursor from the previous page."),
    limit: z.number().int().min(1).max(100).optional().describe("Rows per page, 100 at most (default 50)."),
  }),
  async run(access, input) {
    const filter = toFilter(input.type ?? "all", input);
    const [rows, accounts, currency] = await Promise.all([
      findTransactions(access.userId, filter),
      loadAccounts(access.userId),
      currencyOf(access.userId),
    ]);
    const after = input.cursor ? decodeCursor(input.cursor) : null;
    const start = after ? rows.findIndex((r) => compareRows(r, { date: after.d, type: after.t, id: after.i }) > 0) : 0;
    const limit = input.limit ?? 50;
    const page = start < 0 ? [] : rows.slice(start, start + limit);
    const hasMore = start >= 0 && start + limit < rows.length;
    const names = new Map(accounts.map((a) => [a.id, a.name]));
    const last = page[page.length - 1];
    return {
      currency,
      total_matching: rows.length,
      items: page.map((r) => ({
        id: r.id,
        type: r.type,
        date: r.date,
        label: r.label,
        amount: money(r.amount),
        category: r.category,
        account_id: r.accountId,
        account: r.accountId ? (names.get(r.accountId) ?? null) : null,
        status: r.status,
        transfer_status: r.transferStatus,
      })),
      next_cursor: hasMore && last ? encodeCursor({ d: last.date, t: last.type, i: last.id }) : null,
    };
  },
});

// ── Summary ──────────────────────────────────────────────────────────────────

/** Calendar months touched by the period, both ends included ("2026-01-15".."2026-03-02" → 3). */
export function monthsIn(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number);
  const [ty, tm] = to.split("-").map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

export const getSummary = defineTool({
  name: "get_summary",
  title: "Summary of a period",
  description:
    "Totals for a period (default: the current month in Europe/Paris): income, expenses, net savings, savings rate (%), totals by category, and the budget used by category. " +
    "Computed exactly like the app's screens: confirmed internal transfers and pending expenses are not counted. Budgets are monthly, multiplied by the number of calendar months the period touches.",
  write: false,
  annotations: READ_ONLY,
  inputSchema: z.object({
    from: dateSchema.optional().describe("First day, YYYY-MM-DD (default: 1st of the current month)."),
    to: dateSchema.optional().describe("Last day, YYYY-MM-DD (default: last day of the current month)."),
    account_id: z.string().min(1).optional().describe("Only this bank account (see list_accounts)."),
  }),
  async run(access, input) {
    const today = parisToday();
    const from = input.from ?? `${today.slice(0, 7)}-01`;
    const to = input.to ?? endOfMonth(today);
    if (from > to) throw new McpToolError("INVALID_PERIOD", "`from` is after `to`.");

    const { userId } = access;
    const [allIncomes, allExpenses, accounts, categories, prefs] = await Promise.all([
      loadIncomes(userId),
      loadExpenses(userId),
      loadAccounts(userId),
      loadCategories(userId),
      prisma.userPrefs.findUnique({ where: { userId }, select: { currency: true, monthlyBudget: true } }),
    ]);
    const account = input.account_id ? accounts.find((a) => a.id === input.account_id) : undefined;
    if (input.account_id && !account) throw new McpToolError("NOT_FOUND", "No such account.");

    const inPeriod = (r: { date: string; accountId?: string }) =>
      r.date >= from && r.date <= to && (!account || belongsTo(account, r.accountId));
    const incomes = allIncomes.filter(inPeriod);
    const expenses = allExpenses.filter(inPeriod);

    const months = monthsIn(from, to);
    const byExpense = expenseByCategory(expenses);
    const spent = new Map(byExpense.map((c) => [c.name as string, c.total]));
    const spentTotal = totalExpenses(expenses);
    const overall = Number(prefs?.monthlyBudget ?? 0) * months;
    const overallUsage = budgetUsage(spentTotal, overall);

    return {
      currency: prefs?.currency ?? "USD",
      period: { from, to, months },
      account_id: account?.id ?? null,
      income: money(totalIncome(incomes)),
      expenses: money(spentTotal),
      net_savings: money(netSavings(incomes, expenses)),
      savings_rate: money(savingsRate(incomes, expenses)),
      income_by_category: incomeByCategory(incomes)
        .sort((a, b) => b.total - a.total)
        .map((c) => ({ category: c.name, total: money(c.total), count: c.recordCount })),
      expenses_by_category: byExpense
        .sort((a, b) => b.total - a.total)
        .map((c) => ({ category: c.name, total: money(c.total), count: c.recordCount })),
      budget: overall > 0 ? { budget: money(overall), used: money(spentTotal), percent: money(overallUsage.percent), status: overallUsage.status } : null,
      budget_by_category: categories
        .filter((c) => c.type === "expense" && (c.monthlyBudget ?? 0) > 0)
        .map((c) => {
          const budget = (c.monthlyBudget ?? 0) * months;
          const used = spent.get(c.name) ?? 0;
          const usage = budgetUsage(used, budget);
          return { category: c.name, budget: money(budget), used: money(used), percent: money(usage.percent), status: usage.status };
        })
        .sort((a, b) => b.percent - a.percent),
    };
  },
});

// ── Categories ───────────────────────────────────────────────────────────────

export const listCategories = defineTool({
  name: "list_categories",
  title: "List categories",
  description:
    "The user's income and expense categories: name (the exact value to use in filters and in bulk_update_category), type, icon, monthly budget (expenses) and number of transactions.",
  write: false,
  annotations: READ_ONLY,
  inputSchema: z.object({
    type: z.enum(["income", "expense", "all"]).optional().describe("income, expense or all (default)."),
  }),
  async run(access, input) {
    const { userId } = access;
    const [categories, incomeCounts, expenseCounts] = await Promise.all([
      loadCategories(userId),
      prisma.income.groupBy({ by: ["category"], where: { userId }, _count: { _all: true } }),
      prisma.expense.groupBy({ by: ["category"], where: { userId }, _count: { _all: true } }),
    ]);
    const counts = {
      income: new Map(incomeCounts.map((c) => [c.category, c._count._all])),
      expense: new Map(expenseCounts.map((c) => [c.category, c._count._all])),
    };
    const type = input.type ?? "all";
    return {
      categories: categories
        .filter((c) => type === "all" || c.type === type)
        .map((c) => ({
          name: c.name,
          type: c.type,
          icon: c.icon,
          monthly_budget: c.monthlyBudget ?? null,
          transaction_count: counts[c.type].get(c.name) ?? 0,
        })),
    };
  },
});

// ── Accounts ─────────────────────────────────────────────────────────────────

export const listAccounts = defineTool({
  name: "list_accounts",
  title: "List bank accounts",
  description:
    "The user's bank accounts: name, whether it is the main account (transactions without an account belong to it), current balance (the balance the user entered plus later paid transactions), and the entered balance with its date.",
  write: false,
  annotations: READ_ONLY,
  inputSchema: z.object({}),
  async run(access) {
    const { userId } = access;
    const [accounts, incomes, expenses, currency] = await Promise.all([
      loadAccounts(userId),
      loadIncomes(userId),
      loadExpenses(userId),
      currencyOf(userId),
    ]);
    return {
      currency,
      accounts: accounts.map((a) => ({
        id: a.id,
        name: a.name,
        is_main: a.isMain,
        balance: money(accountBalance(a, incomes, expenses)),
        entered_balance: money(a.balance),
        entered_balance_date: a.balanceDate,
      })),
    };
  },
});

// ── Change log ───────────────────────────────────────────────────────────────

export const listRecentChanges = defineTool({
  name: "list_recent_changes",
  title: "List recent MCP changes",
  description:
    "Changes made to the user's data through this MCP server (by any connected assistant), newest first: id (for undo_change), tool, summary, date, and whether it was undone.",
  write: false,
  annotations: READ_ONLY,
  inputSchema: z.object({
    limit: z.number().int().min(1).max(100).optional().describe("How many, 100 at most (default 20)."),
  }),
  async run(access, input) {
    const rows = await prisma.mcpChange.findMany({
      where: { userId: access.userId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit ?? 20,
      select: { id: true, tool: true, summary: true, createdAt: true, undoneAt: true, clientId: true },
    });
    const clients = await prisma.oauthClient.findMany({
      where: { clientId: { in: [...new Set(rows.map((r) => r.clientId))] } },
      select: { clientId: true, name: true },
    });
    const names = new Map(clients.map((c) => [c.clientId, c.name]));
    return {
      changes: rows.map((r) => ({
        id: r.id,
        tool: r.tool,
        summary: r.summary,
        created_at: r.createdAt.toISOString(),
        undone: r.undoneAt !== null,
        undone_at: r.undoneAt?.toISOString() ?? null,
        client: names.get(r.clientId) ?? r.clientId,
        by_this_client: r.clientId === access.clientId,
      })),
    };
  },
});

export const READ_TOOLS = [listTransactions, getSummary, listCategories, listAccounts, listRecentChanges];
