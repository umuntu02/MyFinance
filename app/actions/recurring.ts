"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { serializeRecurring } from "@/lib/serialize";
import type { Recurring } from "@/types";
import { requireUserId } from "./_session";
import { syncOccurrences } from "@/lib/schedule-server";

// ─────────────────────────────────────────────────────────────────────────────
// Recurring payments (phase 3). A series detected in the user's own history
// (lib/recurring.ts) is recorded only when the user decides: "confirmed" (it
// feeds the forecast) or "dismissed" (not proposed again). Scoped to the
// session user; one decision per (type, signature).
// ─────────────────────────────────────────────────────────────────────────────

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date");

const seriesInput = z.object({
  type: z.enum(["income", "expense"]),
  signature: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(100),
  amount: z.number().finite().nonnegative().max(1e9),
  frequency: z.enum(["weekly", "monthly"]),
  lastDate: dateString,
  variableAmount: z.boolean().optional(),
});

export type SeriesInput = z.infer<typeof seriesInput>;

export async function decideRecurring(input: SeriesInput, status: "confirmed" | "dismissed"): Promise<Recurring> {
  const userId = await requireUserId();
  const data = seriesInput.parse(input);
  const s = z.enum(["confirmed", "dismissed"]).parse(status);
  const fields = { ...data, lastDate: new Date(data.lastDate), status: s };
  const row = await prisma.recurring.upsert({
    where: { userId_type_signature: { userId, type: data.type, signature: data.signature } },
    update: fields,
    create: { userId, ...fields },
  });
  // Phase 5: a confirmed series gets this month's occurrence at once.
  if (s === "confirmed") await syncOccurrences(userId);
  return serializeRecurring(row);
}

/** Change the expected amount of a confirmed series. */
export async function updateRecurringAmount(id: string, amount: number): Promise<Recurring> {
  const userId = await requireUserId();
  const value = z.number().finite().nonnegative().max(1e9).parse(amount);
  const { count } = await prisma.recurring.updateMany({ where: { id, userId }, data: { amount: value } });
  if (count === 0) throw new Error("NOT_FOUND");
  return serializeRecurring(await prisma.recurring.findFirstOrThrow({ where: { id, userId } }));
}

/** Forget a decision: the series may be proposed again. */
export async function removeRecurring(id: string): Promise<void> {
  const userId = await requireUserId();
  await prisma.recurring.deleteMany({ where: { id: z.string().min(1).parse(id), userId } });
}
