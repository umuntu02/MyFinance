import { z } from "zod";

import type { Prisma } from "@/generated/client";
import { prisma } from "@/lib/prisma";
import { findTransferCandidates, TRANSFER_MAX_DAYS } from "@/lib/transfers";
import { loadAccounts } from "@/lib/core/accounts";
import type { Db } from "@/lib/core/db";
import { loadExpenses, loadIncomes } from "@/lib/core/transactions";
import { decideTransfer, loadTransfers, removeTransfer, type TransferRow, type TransferStatus } from "@/lib/core/transfers";
import type { Expense, Income } from "@/types";
import { McpToolError } from "../errors";
import type { McpAccess } from "../access";
import { currencyOf, dateSchema, defineTool, LABELS_ARE_DATA, money, READ_ONLY, WRITE } from "./shared";

// ─────────────────────────────────────────────────────────────────────────────
// Internal transfers: money moved between the user's own accounts appears as
// an expense and an income of the same amount. The app PROPOSES such pairs;
// the user confirms them (both legs then leave every total; nothing is
// deleted) or rejects them (not proposed again). Same logic as the Transfers
// page (lib/transfers.ts, lib/core/transfers.ts). Every write is logged in
// McpChange with the exact decision before and after, and can be undone.
// ─────────────────────────────────────────────────────────────────────────────

/** A decision as stored in the change log (dates as ISO strings). */
export type TransferState = {
  id: string;
  expenseId: string;
  incomeId: string;
  status: TransferStatus;
  createdAt: string;
  updatedAt: string;
};

/** A change log entry of a transfer tool. `undoes`: see undo_change. */
export type TransferChangeState = { kind: "transfer"; transfer: TransferState | null; undoes?: string };

const toState = (r: TransferRow | null): TransferState | null =>
  r && { id: r.id, expenseId: r.expenseId, incomeId: r.incomeId, status: r.status, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() };

export function isTransferState(value: Prisma.JsonValue): value is TransferChangeState & Prisma.JsonObject {
  return !!value && typeof value === "object" && !Array.isArray(value) && (value as { kind?: unknown }).kind === "transfer";
}

/** The core's errors, as tool errors. */
function coreError(err: unknown): never {
  if (err instanceof Error) {
    if (err.message === "NOT_FOUND") throw new McpToolError("NOT_FOUND", "No such expense or income (ids from list_internal_transfers or list_transactions).");
    if (err.message === "AMOUNT_MISMATCH") throw new McpToolError("AMOUNT_MISMATCH", "The two transactions do not have the same amount: they cannot be one transfer.");
    if (err.message === "ALREADY_LINKED") throw new McpToolError("ALREADY_LINKED", "One of the two transactions is already in another pair (confirmed or rejected): undo that one first.");
  }
  throw err;
}

// ── list_internal_transfers ──────────────────────────────────────────────────

type Leg = { id: string; date: string; label: string; amount: number; account_id: string | null; account: string | null };

export const listInternalTransfers = defineTool({
  name: "list_internal_transfers",
  title: "List internal transfers",
  description:
    `Pairs of an expense and an income of the same amount that look like money moved between the user's own accounts. ` +
    `status "proposed": pairs the app suggests (same amount, at most ${TRANSFER_MAX_DAYS} days apart, a transfer-like label or the same day), not decided yet; ` +
    `"confirmed": the user's transfers (both legs are left out of every total); "rejected": pairs the user said are not transfers. ` +
    `Each item gives both legs (id, date, label, amount, account). Use confirm_internal_transfer / reject_internal_transfer on proposed pairs, ` +
    `undo_internal_transfer to forget a decision. ` + LABELS_ARE_DATA,
  write: false,
  annotations: READ_ONLY,
  inputSchema: z.object({
    status: z.enum(["proposed", "confirmed", "rejected", "all"]).optional().describe("Which pairs (default all)."),
    from: dateSchema.optional().describe("Only pairs whose expense is on or after this date (YYYY-MM-DD)."),
    to: dateSchema.optional().describe("Only pairs whose expense is on or before this date (YYYY-MM-DD)."),
    limit: z.number().int().min(1).max(100).optional().describe("How many items, 100 at most (default 50)."),
    offset: z.number().int().min(0).optional().describe("Skip this many items (pagination: next_offset of the previous call)."),
  }),
  async run(access, input) {
    if (input.from && input.to && input.from > input.to) throw new McpToolError("INVALID_PERIOD", "`from` is after `to`.");
    const [expenses, incomes, transfers, accounts, currency] = await Promise.all([
      loadExpenses(access.userId),
      loadIncomes(access.userId),
      loadTransfers(access.userId),
      loadAccounts(access.userId),
      currencyOf(access.userId),
    ]);
    const main = accounts.find((a) => a.isMain) ?? null;
    const accountName = new Map(accounts.map((a) => [a.id, a.name]));
    const leg = (t: Expense | Income, label: string): Leg => {
      const accountId = t.accountId ?? main?.id ?? null;
      return { id: t.id, date: t.date, label, amount: money(t.amount), account_id: accountId, account: accountId ? accountName.get(accountId) ?? null : null };
    };
    const expenseById = new Map(expenses.map((e) => [e.id, e]));
    const incomeById = new Map(incomes.map((i) => [i.id, i]));
    const dayDiff = (a: string, b: string) => Math.round(Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000);

    // Proposed pairs: exactly what the Transfers page shows.
    const proposed = findTransferCandidates(expenses, incomes, transfers).map((c) => ({
      status: "proposed" as const,
      transfer_id: null,
      date: c.expense.date,
      amount: money(c.expense.amount),
      days_apart: c.days,
      expense: leg(c.expense, c.expense.description),
      income: leg(c.income, c.income.source),
    }));
    const decided = transfers.flatMap((t) => {
      const e = expenseById.get(t.expenseId);
      const i = incomeById.get(t.incomeId);
      if (!e || !i) return [];
      return [{
        status: t.status === "confirmed" ? ("confirmed" as const) : ("rejected" as const),
        transfer_id: t.id,
        date: e.date,
        amount: money(e.amount),
        days_apart: dayDiff(e.date, i.date),
        expense: leg(e, e.description),
        income: leg(i, i.source),
      }];
    });

    const inPeriod = [...proposed, ...decided].filter((p) => (!input.from || p.date >= input.from) && (!input.to || p.date <= input.to));
    const counts = { proposed: 0, confirmed: 0, rejected: 0 };
    for (const p of inPeriod) counts[p.status]++;
    const status = input.status ?? "all";
    const matching = inPeriod
      .filter((p) => status === "all" || p.status === status)
      .sort((a, b) => b.date.localeCompare(a.date) || a.expense.id.localeCompare(b.expense.id));
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 50;
    const items = matching.slice(offset, offset + limit);
    return {
      currency,
      counts,
      total_matching: matching.length,
      items,
      next_offset: offset + items.length < matching.length ? offset + items.length : null,
    };
  },
});

// ── confirm / reject ─────────────────────────────────────────────────────────

const pairSchema = z.object({
  expense_id: z.string().min(1).max(100).describe("The expense leg (money out), from list_internal_transfers."),
  income_id: z.string().min(1).max(100).describe("The income leg (money in), from list_internal_transfers."),
});

async function decide(access: McpAccess, input: z.infer<typeof pairSchema>, status: TransferStatus, tool: string) {
  const pair = { expenseId: input.expense_id, incomeId: input.income_id };
  // Deciding again what is already decided changes nothing and logs nothing.
  const same = await prisma.transfer.findFirst({ where: { userId: access.userId, ...pair, status } });
  if (same) return { transfer_id: same.id, status: statusName(status), unchanged: true, change_id: null };

  return prisma.$transaction(async (tx) => {
    const { before, row } = await decideTransfer(access.userId, pair, status, tx).catch(coreError);
    const amount = await tx.expense.findFirst({ where: { id: pair.expenseId, userId: access.userId }, select: { amount: true } });
    const change = await tx.mcpChange.create({
      data: {
        userId: access.userId,
        clientId: access.clientId,
        tool,
        // No bank label in the summary: ids and amount only.
        summary: `Internal transfer ${statusName(status)}${before ? ` (was ${statusName(before.status)})` : ""}: expense ${pair.expenseId} + income ${pair.incomeId}, ${amount ? money(Number(amount.amount)) : "?"}`,
        before: { kind: "transfer", transfer: toState(before) } satisfies TransferChangeState,
        after: { kind: "transfer", transfer: toState(row) } satisfies TransferChangeState,
      },
    });
    return { transfer_id: row.id, status: statusName(status), previous_status: before ? statusName(before.status) : null, unchanged: false, change_id: change.id };
  });
}

const statusName = (s: TransferStatus) => (s === "confirmed" ? "confirmed" : "rejected");

export const confirmInternalTransfer = defineTool({
  name: "confirm_internal_transfer",
  title: "Confirm an internal transfer",
  description:
    "Confirm that an expense and an income of the same amount are one transfer between the user's own accounts: both legs are then left out of every income, expense and budget total (nothing is deleted). " +
    "Ask the user first. Refused if the amounts differ or a leg is already in another pair. Returns a change_id usable with undo_change (or use undo_internal_transfer).",
  write: true,
  annotations: WRITE,
  inputSchema: pairSchema,
  async run(access, input) {
    return decide(access, input, "confirmed", "confirm_internal_transfer");
  },
});

export const rejectInternalTransfer = defineTool({
  name: "reject_internal_transfer",
  title: "Reject a proposed internal transfer",
  description:
    "Tell the app that a proposed pair is NOT a transfer between the user's own accounts: it is not proposed again and both legs keep counting in the totals. " +
    "Refused if the amounts differ or a leg is already in another pair. Returns a change_id usable with undo_change (or use undo_internal_transfer).",
  write: true,
  annotations: WRITE,
  inputSchema: pairSchema,
  async run(access, input) {
    return decide(access, input, "dismissed", "reject_internal_transfer");
  },
});

// ── undo_internal_transfer ───────────────────────────────────────────────────

export const undoInternalTransfer = defineTool({
  name: "undo_internal_transfer",
  title: "Forget an internal transfer decision",
  description:
    "Forget the user's decision on a pair (transfer_id from list_internal_transfers): a confirmed transfer counts in the totals again, a rejected pair may be proposed again. " +
    "Logged: returns a change_id usable with undo_change to put the decision back.",
  write: true,
  annotations: WRITE,
  inputSchema: z.object({
    transfer_id: z.string().min(1).max(100).describe("The decided pair's transfer_id (confirmed or rejected)."),
  }),
  async run(access, input) {
    return prisma.$transaction(async (tx) => {
      // Another user's decision is not found.
      const removed = await removeTransfer(access.userId, input.transfer_id, tx);
      if (!removed) throw new McpToolError("NOT_FOUND", "No such internal transfer decision.");
      const change = await tx.mcpChange.create({
        data: {
          userId: access.userId,
          clientId: access.clientId,
          tool: "undo_internal_transfer",
          summary: `Internal transfer decision forgotten (was ${statusName(removed.status)}): expense ${removed.expenseId} + income ${removed.incomeId}`,
          before: { kind: "transfer", transfer: toState(removed) } satisfies TransferChangeState,
          after: { kind: "transfer", transfer: null } satisfies TransferChangeState,
        },
      });
      return { transfer_id: removed.id, forgotten_status: statusName(removed.status), change_id: change.id };
    });
  },
});

// ── Undo of a transfer change (used by undo_change) ──────────────────────────

/** STALE unless both legs still exist and have the same amount. */
async function assertSameAmount(tx: Db, userId: string, s: TransferState): Promise<void> {
  const [e, i] = await Promise.all([
    tx.expense.findFirst({ where: { id: s.expenseId, userId }, select: { amount: true } }),
    tx.income.findFirst({ where: { id: s.incomeId, userId }, select: { amount: true } }),
  ]);
  if (!e || !i || !e.amount.equals(i.amount)) {
    throw new McpToolError("STALE", "A transaction of this pair was deleted or its amount changed since: nothing was undone.", { changed_ids: [s.expenseId, s.incomeId] });
  }
}

/**
 * Put a transfer decision back to `before`, only if the pair is still exactly
 * in `after` (same decision, status and updatedAt; or no decision at all).
 * Throws STALE otherwise, touching nothing. Returns the state after the undo.
 */
export async function undoTransferChange(
  tx: Db,
  userId: string,
  before: TransferState | null,
  after: TransferState | null,
): Promise<TransferState | null> {
  const legs = after ?? before;
  if (!legs) throw new McpToolError("INVALID_CHANGE", "This change cannot be undone.");
  const cur = await tx.transfer.findFirst({ where: { userId, OR: [{ expenseId: legs.expenseId }, { incomeId: legs.incomeId }] } });
  const stillAfter = after === null
    ? cur === null
    : !!cur && cur.id === after.id && cur.expenseId === after.expenseId && cur.incomeId === after.incomeId &&
      cur.status === after.status && cur.updatedAt.toISOString() === after.updatedAt;
  if (!stillAfter) {
    throw new McpToolError("STALE", "This pair was decided again since that change: nothing was undone.", { changed_ids: [cur?.id ?? legs.id] });
  }

  // The writes re-check the state they expect, so a decision made meanwhile
  // is never overwritten (STALE instead).
  const stale = () => new McpToolError("STALE", "This pair was decided again since that change: nothing was undone.", { changed_ids: [legs.id] });
  if (before === null) {
    const { count } = await tx.transfer.deleteMany({ where: { id: after!.id, userId, status: after!.status, updatedAt: new Date(after!.updatedAt) } });
    if (count !== 1) throw stale();
    return null;
  }
  // A pair is only ever confirmed with equal amounts (as decideTransfer checks).
  if (before.status === "confirmed") await assertSameAmount(tx, userId, before);
  if (after !== null) {
    const { count } = await tx.transfer.updateMany({
      where: { id: after.id, userId, status: after.status, updatedAt: new Date(after.updatedAt) },
      data: { status: before.status, updatedAt: new Date(before.updatedAt) },
    });
    if (count !== 1) throw stale();
    return toState(await tx.transfer.findFirstOrThrow({ where: { id: after.id, userId } }));
  }
  // The decision was forgotten: put it back as it was (same id and dates), if
  // both legs still exist.
  const [expense, income] = await Promise.all([
    tx.expense.findFirst({ where: { id: before.expenseId, userId }, select: { id: true } }),
    tx.income.findFirst({ where: { id: before.incomeId, userId }, select: { id: true } }),
  ]);
  if (!expense || !income) {
    throw new McpToolError("STALE", "A transaction of this pair was deleted since: nothing was undone.", { changed_ids: [before.expenseId, before.incomeId] });
  }
  const row = await tx.transfer.create({
    data: {
      id: before.id,
      userId,
      expenseId: before.expenseId,
      incomeId: before.incomeId,
      status: before.status,
      createdAt: new Date(before.createdAt),
      updatedAt: new Date(before.updatedAt),
    },
  });
  return toState(row);
}

export const TRANSFER_READ_TOOLS = [listInternalTransfers];
export const TRANSFER_WRITE_TOOLS = [confirmInternalTransfer, rejectInternalTransfer, undoInternalTransfer];
