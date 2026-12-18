"use server";

import { decideTransfer, removeTransfer as removeTransferCore } from "@/lib/core/transfers";
import { serializeTransfer } from "@/lib/serialize";
import type { TransferLink } from "@/types";
import { requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Internal transfers (phase 2). The logic lives in lib/core/transfers.ts
// (shared with the MCP server); these actions add the session user.
// ─────────────────────────────────────────────────────────────────────────────

export async function confirmTransfer(pair: { expenseId: string; incomeId: string }): Promise<TransferLink> {
  const userId = await requireUserId();
  return serializeTransfer((await decideTransfer(userId, pair, "confirmed")).row);
}

export async function dismissTransfer(pair: { expenseId: string; incomeId: string }): Promise<TransferLink> {
  const userId = await requireUserId();
  return serializeTransfer((await decideTransfer(userId, pair, "dismissed")).row);
}

/** Forget a decision: a confirmed pair counts in the totals again. */
export async function removeTransfer(id: string): Promise<void> {
  const userId = await requireUserId();
  await removeTransferCore(userId, id);
}
