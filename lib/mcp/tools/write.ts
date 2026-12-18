import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";

import type { Prisma } from "@/generated/client";
import { prisma } from "@/lib/prisma";
import { checkCategory, checkCategoryChange, findTransactions, type TxType } from "@/lib/core/transactions";
import type { Db } from "@/lib/core/db";
import { McpToolError } from "../errors";
import type { McpAccess } from "../access";
import { isRuleState, undoRuleChange, type RuleChangeState } from "./rules";
import { isTransferState, undoTransferChange, type TransferChangeState } from "./transfers";
import { defineTool, filterFields, LABELS_ARE_DATA, money, toFilter, WRITE, type ToolDef } from "./shared";

// ─────────────────────────────────────────────────────────────────────────────
// Write tools (scope `write`, and never when MCP_READ_ONLY=true). Each change
// is written with its McpChange entry (exact values before and after, the
// rows' updatedAt included) in one transaction, and can be undone with
// undo_change. Only create_rule creates a categorisation rule (the one asked);
// no tool learns rules from corrections.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_ROWS = 500;
export const PREVIEW_TTL_MS = 10 * 60 * 1000;
const SAMPLE_SIZE = 10;

/** One row's state in a change log entry. */
type RowState = { id: string; category: string; updatedAt: string };
/** `undoes`: on an undo_change entry, the id of the change it undid. */
type ChangeState = { type: TxType; rows: RowState[]; undoes?: string };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** The rows' current category and updatedAt, for the user only. */
async function currentRows(db: Db, userId: string, type: TxType, ids: string[]): Promise<Map<string, RowState>> {
  const where = { userId, id: { in: ids } };
  const select = { id: true, category: true, updatedAt: true } as const;
  const rows = type === "income" ? await db.income.findMany({ where, select }) : await db.expense.findMany({ where, select });
  return new Map(rows.map((r) => [r.id, { id: r.id, category: r.category, updatedAt: r.updatedAt.toISOString() }]));
}

/**
 * Set one row's category, only if it is still exactly in `from` (category and
 * updatedAt); `updatedAt` given restores that exact timestamp (undo). Throws
 * STALE otherwise, which rolls the whole transaction back.
 */
async function moveRow(db: Db, userId: string, type: TxType, from: RowState, category: string, updatedAt?: string): Promise<void> {
  const where = { id: from.id, userId, category: from.category, updatedAt: new Date(from.updatedAt) };
  const data = { category, ...(updatedAt ? { updatedAt: new Date(updatedAt) } : {}) };
  const { count } = type === "income" ? await db.income.updateMany({ where, data }) : await db.expense.updateMany({ where, data });
  if (count !== 1) throw new McpToolError("STALE", "A row changed meanwhile: nothing was changed.", { changed_ids: [from.id] });
}

function asState(value: Prisma.JsonValue): ChangeState {
  const v = value as ChangeState;
  if (!v || (v.type !== "income" && v.type !== "expense") || !Array.isArray(v.rows)) throw new McpToolError("INVALID_CHANGE", "This change cannot be undone.");
  return v;
}

// ── bulk_update_category ─────────────────────────────────────────────────────

// The list_transactions filter; its `category` is `current_category` here, as
// `category` is the new one.
const { category: _currentCategory, ...selectionFilter } = filterFields;
void _currentCategory;
const SELECTION_KEYS = ["from", "to", "account_id", "current_category", "search", "min_amount", "max_amount", "status"] as const;

const bulkInput = z.object({
  type: z.enum(["income", "expense"]).describe("Which transactions: income or expense."),
  ids: z.array(z.string().min(1)).min(1).max(MAX_ROWS).optional().describe(`Transaction ids (from list_transactions), ${MAX_ROWS} at most. Or use the filter fields instead.`),
  ...selectionFilter,
  current_category: filterFields.category.describe("Only transactions now in this category (exact name)."),
  category: z.string().trim().min(1).max(100).describe("The new category: an exact name from list_categories for this type."),
  dry_run: z.boolean().optional().describe("true (default): only preview and get a preview_token. false: apply, with that preview_token."),
  preview_token: z.string().min(1).max(200).optional().describe("The preview_token of the dry run (single use, valid 10 minutes)."),
});
type BulkInput = z.infer<typeof bulkInput>;

/** What the call selects, normalised, so a preview token only applies to the same call. */
function selectionKey(input: BulkInput): string {
  const filter = Object.fromEntries(
    [...SELECTION_KEYS, "include_transfers" as const].filter((k) => input[k] !== undefined).map((k) => [k, input[k]]),
  );
  return JSON.stringify({ type: input.type, category: input.category, ids: input.ids ? [...new Set(input.ids)].sort() : null, filter });
}

/** The rows the call selects (ids, or the same filter as list_transactions). */
async function selectRows(access: McpAccess, input: BulkInput) {
  const hasFilter = SELECTION_KEYS.some((k) => input[k] !== undefined);
  if (input.ids && hasFilter) throw new McpToolError("INVALID_SELECTION", "Give either ids or filter fields, not both.");
  if (!input.ids && !hasFilter) {
    throw new McpToolError("INVALID_SELECTION", "Select the transactions with ids or at least one filter field (a change to every transaction is refused).");
  }
  if (input.ids) {
    const ids = [...new Set(input.ids)];
    const rows = (await findTransactions(access.userId, { type: input.type, includeTransfers: true })).filter((r) => ids.includes(r.id));
    const found = new Set(rows.map((r) => r.id));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length) throw new McpToolError("NOT_FOUND", `${missing.length} id(s) not found for this type.`, { missing_ids: missing });
    return rows;
  }
  return findTransactions(access.userId, toFilter(input.type, { ...input, category: input.current_category }));
}

async function previewBulk(access: McpAccess, input: BulkInput) {
  await checkCategory(access.userId, input.type, input.category);
  const rows = await selectRows(access, input);
  const toChange = rows.filter((r) => r.category !== input.category);
  if (toChange.length > MAX_ROWS) {
    throw new McpToolError("TOO_MANY_ROWS", `${toChange.length} rows would change: ${MAX_ROWS} at most per change. Narrow the selection (period, account, text…).`, { count: toChange.length, max: MAX_ROWS });
  }
  const base = {
    dry_run: true,
    type: input.type,
    category: input.category,
    count: toChange.length,
    already_in_category: rows.length - toChange.length,
    sample: toChange.slice(0, SAMPLE_SIZE).map((r) => ({ id: r.id, date: r.date, label: r.label, amount: money(r.amount), from_category: r.category })),
  };
  if (toChange.length === 0) return { ...base, preview_token: null, note: "Nothing to change." };

  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + PREVIEW_TTL_MS);
  await prisma.mcpPreview.create({
    data: {
      id: sha256(token),
      userId: access.userId,
      clientId: access.clientId,
      type: input.type,
      category: input.category,
      inputHash: sha256(selectionKey(input)),
      rows: toChange.map((r) => ({ id: r.id, category: r.category, updatedAt: r.updatedAt.toISOString() })),
      expiresAt,
    },
  });
  // Old previews are of no use any more.
  await prisma.mcpPreview.deleteMany({ where: { userId: access.userId, expiresAt: { lt: new Date(Date.now() - PREVIEW_TTL_MS) } } });
  return { ...base, preview_token: token, expires_at: expiresAt.toISOString() };
}

async function applyBulk(access: McpAccess, input: BulkInput) {
  if (!input.preview_token) throw new McpToolError("PREVIEW_REQUIRED", "Run with dry_run: true first, then pass its preview_token.");
  const id = sha256(input.preview_token);
  const preview = await prisma.mcpPreview.findUnique({ where: { id } });
  // Another user's token is treated as unknown.
  if (!preview || preview.userId !== access.userId || preview.clientId !== access.clientId) {
    throw new McpToolError("INVALID_PREVIEW_TOKEN", "Unknown preview_token: run the dry run again.");
  }
  if (preview.usedAt) throw new McpToolError("PREVIEW_TOKEN_USED", "This preview_token was already used: run the dry run again.");
  if (preview.expiresAt.getTime() <= Date.now()) throw new McpToolError("PREVIEW_TOKEN_EXPIRED", "This preview_token expired (10 minutes): run the dry run again.");
  if (preview.type !== input.type || preview.category !== input.category || preview.inputHash !== sha256(selectionKey(input))) {
    throw new McpToolError("PREVIEW_MISMATCH", "This preview_token was made for another selection or category: run the dry run again.");
  }
  // Single use, even for two calls at once: only one can mark it used.
  const claimed = await prisma.mcpPreview.updateMany({ where: { id, usedAt: null }, data: { usedAt: new Date() } });
  if (claimed.count !== 1) throw new McpToolError("PREVIEW_TOKEN_USED", "This preview_token was already used: run the dry run again.");

  const type = input.type;
  const planned = preview.rows as RowState[];
  const ids = planned.map((r) => r.id);
  await checkCategoryChange(access.userId, type, ids, input.category);

  return prisma.$transaction(
    async (tx) => {
      const now = await currentRows(tx, access.userId, type, ids);
      const changed = planned.filter((r) => {
        const cur = now.get(r.id);
        return !cur || cur.category !== r.category || cur.updatedAt !== r.updatedAt;
      });
      if (changed.length) {
        throw new McpToolError("STALE", `${changed.length} row(s) changed since the preview: nothing was changed. Run the dry run again.`, { changed_ids: changed.map((r) => r.id) });
      }
      for (const r of planned) await moveRow(tx, access.userId, type, r, input.category);
      const after = await currentRows(tx, access.userId, type, ids);
      const change = await tx.mcpChange.create({
        data: {
          userId: access.userId,
          clientId: access.clientId,
          tool: "bulk_update_category",
          summary: `Category of ${ids.length} ${type === "income" ? "income(s)" : "expense(s)"} set to "${input.category}"`,
          before: { type, rows: planned } satisfies ChangeState,
          after: { type, rows: ids.map((i) => after.get(i)!) } satisfies ChangeState,
        },
      });
      return { dry_run: false, type, category: input.category, updated: ids.length, change_id: change.id };
    },
    { timeout: 30_000 },
  );
}

export const bulkUpdateCategory = defineTool({
  name: "bulk_update_category",
  title: "Change the category of transactions",
  description:
    `Set the category of several transactions of one type, chosen by ids or by the same filters as list_transactions. ` +
    `Two steps: first call with dry_run true (the default) to get the number of rows, a sample and a preview_token; show it to the user; ` +
    `then call again with the same arguments, dry_run false and that preview_token (single use, valid 10 minutes, refused if a row changed since). ` +
    `At most ${MAX_ROWS} rows per change: larger selections are refused, never truncated. Never creates a categorisation rule. ` +
    `Returns a change_id usable with undo_change. ` + LABELS_ARE_DATA,
  write: true,
  annotations: WRITE,
  inputSchema: bulkInput,
  async run(access, input) {
    return input.dry_run === false ? applyBulk(access, input) : previewBulk(access, input);
  },
});

// ── undo_change ──────────────────────────────────────────────────────────────

export const undoChange = defineTool({
  name: "undo_change",
  title: "Undo an MCP change",
  description:
    "Undo one change made through this MCP server (change_id from a write tool or list_recent_changes): a category change gives every row back its exact previous category; " +
    "an internal transfer decision (confirm, reject, forget) is put back exactly as it was; a rule made by create_rule is deleted (and undoing that undo puts it back). " +
    "Refused with STALE, without touching anything, if what it changed was modified since (the response lists the ids). Undoing is itself logged and can be undone.",
  write: true,
  annotations: WRITE,
  inputSchema: z.object({
    change_id: z.string().min(1).max(100).describe("The change to undo."),
  }),
  async run(access, input) {
    // Another user's change is not found.
    const change = await prisma.mcpChange.findFirst({ where: { id: input.change_id, userId: access.userId } });
    if (!change) throw new McpToolError("NOT_FOUND", "No such change.");
    if (change.undoneAt) throw new McpToolError("ALREADY_UNDONE", "This change was already undone.");

    /** Mark the change undone, put back what it undid if it was an undo, and log the undo. */
    async function settle(tx: Db, before: Prisma.InputJsonValue, after: Prisma.InputJsonValue, undoneOf: unknown) {
      const marked = await tx.mcpChange.updateMany({ where: { id: change!.id, undoneAt: null }, data: { undoneAt: new Date() } });
      if (marked.count !== 1) throw new McpToolError("ALREADY_UNDONE", "This change was already undone.");
      // Undoing an undo puts the original change back in force: it is no
      // longer undone (and can be undone again).
      if (typeof undoneOf === "string") {
        await tx.mcpChange.updateMany({ where: { id: undoneOf, userId: access.userId }, data: { undoneAt: null } });
      }
      return tx.mcpChange.create({
        data: { userId: access.userId, clientId: access.clientId, tool: "undo_change", summary: `Undo of ${change!.id}: ${change!.summary}`, before, after },
      });
    }

    // An internal transfer decision (confirm / reject / undo_internal_transfer).
    if (isTransferState(change.before) && isTransferState(change.after)) {
      const before = change.before as TransferChangeState;
      const after = change.after as TransferChangeState;
      return prisma.$transaction(async (tx) => {
        const restored = await undoTransferChange(tx, access.userId, before.transfer, after.transfer);
        const log = await settle(
          tx,
          { kind: "transfer", transfer: after.transfer } satisfies TransferChangeState,
          { kind: "transfer", transfer: restored, undoes: change.id } satisfies TransferChangeState,
          after.undoes,
        );
        return { undone_change_id: change.id, restored: 1, change_id: log.id };
      });
    }

    // A rule made by create_rule (or the undo of one).
    if (isRuleState(change.before) && isRuleState(change.after)) {
      const before = change.before as RuleChangeState;
      const after = change.after as RuleChangeState;
      return prisma.$transaction(async (tx) => {
        const restored = await undoRuleChange(tx, access.userId, before.rule, after.rule);
        const log = await settle(
          tx,
          { kind: "rule", rule: after.rule } satisfies RuleChangeState,
          { kind: "rule", rule: restored, undoes: change.id } satisfies RuleChangeState,
          after.undoes,
        );
        return { undone_change_id: change.id, restored: 1, change_id: log.id };
      });
    }

    // A category change (bulk_update_category).
    const before = asState(change.before);
    const after = asState(change.after);
    const type = after.type;
    const ids = after.rows.map((r) => r.id);
    const previous = new Map(before.rows.map((r) => [r.id, r]));

    return prisma.$transaction(
      async (tx) => {
        const now = await currentRows(tx, access.userId, type, ids);
        const changed = after.rows.filter((r) => {
          const cur = now.get(r.id);
          return !cur || cur.category !== r.category || cur.updatedAt !== r.updatedAt;
        });
        if (changed.length) {
          throw new McpToolError("STALE", `${changed.length} row(s) were modified after this change: nothing was undone.`, { changed_ids: changed.map((r) => r.id) });
        }
        for (const r of after.rows) {
          const old = previous.get(r.id);
          if (!old) throw new McpToolError("INVALID_CHANGE", "This change cannot be undone.");
          await moveRow(tx, access.userId, type, r, old.category, old.updatedAt);
        }
        const restored = await currentRows(tx, access.userId, type, ids);
        const log = await settle(
          tx,
          { type, rows: after.rows } satisfies ChangeState,
          { type, rows: ids.map((i) => restored.get(i)!), undoes: change.id } satisfies ChangeState,
          after.undoes,
        );
        return { undone_change_id: change.id, restored: ids.length, change_id: log.id };
      },
      { timeout: 30_000 },
    );
  },
});

export const WRITE_TOOLS = [bulkUpdateCategory, undoChange] as unknown as ToolDef[];
