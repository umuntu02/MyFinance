"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { getUserData } from "@/lib/data";
import { addDays, localToday } from "@/lib/dates";
import { normalizeLabel, signatureFor } from "@/lib/categorize";
import { baseSignature, dateInMonth, periodOf, planConversion, type ConversionLine } from "@/lib/schedule";
import { applyLink, reconcile, syncOccurrences, useAsEstimate } from "@/lib/schedule-server";
import {
  serializeExpense, serializeOccurrence, serializeRecurring, serializeTontine,
} from "@/lib/serialize";
import type { FinanceSnapshot } from "@/store/useFinanceStore";
import { requireUserId } from "./_session";
import { resolveAccountId } from "./_accounts";

// ─────────────────────────────────────────────────────────────────────────────
// Scheduled payments (phase 5): recurring charges and incomes created or
// edited by hand, their occurrences (paid by bank or in cash, cancelled,
// reopened, linked to an operation) and the one-off conversion of the old
// "À payer - …" pending expenses, which can be undone exactly.
// Every action is scoped to the session user and returns a fresh snapshot.
// ─────────────────────────────────────────────────────────────────────────────

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date");
const id = z.string().min(1).max(100);
const money = z.number().finite().nonnegative().max(1e9);

const seriesForm = z.object({
  type: z.enum(["income", "expense"]),
  label: z.string().trim().min(1).max(200),
  amount: money,
  category: z.string().trim().min(1).max(100),
  accountId: z.string().max(100).nullable().optional(),
  frequency: z.enum(["weekly", "monthly"]),
  dayOfMonth: z.number().int().min(1).max(31),
  keywords: z.array(z.string().max(60)).max(5),
  variableAmount: z.boolean(),
  endDate: dateString.nullable().optional(),
  /** First expected date (creation only). */
  firstDate: dateString.optional(),
});

export type SeriesForm = z.infer<typeof seriesForm>;

function cleanKeywords(list: string[]): string[] {
  return [...new Set(list.map(normalizeLabel).filter(Boolean))];
}

/** A fresh snapshot (after a change made elsewhere, e.g. a recurring decision). */
export async function loadSnapshot(): Promise<FinanceSnapshot> {
  await requireUserId();
  return getUserData();
}

// ── Series ────────────────────────────────────────────────────────────────────

export async function createSeries(input: SeriesForm): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const data = seriesForm.parse(input);
  const accountId = (await resolveAccountId(userId, data.accountId ?? null)) ?? null;
  const keywords = cleanKeywords(data.keywords);
  const today = localToday();
  const firstDate = data.firstDate ?? (data.frequency === "monthly" ? dateInMonth(today.slice(0, 7), data.dayOfMonth) : today);

  const base = signatureFor(keywords[0] ?? data.label) ?? (normalizeLabel(data.label) || "charge");
  const taken = new Set(
    (await prisma.recurring.findMany({ where: { userId, type: data.type }, select: { signature: true } })).map((r) => r.signature),
  );
  let signature = base;
  for (let n = 2; taken.has(signature); n++) signature = `${base} #${n}`;

  await prisma.recurring.create({
    data: {
      userId, type: data.type, signature, label: data.label, category: data.category, amount: data.amount,
      frequency: data.frequency, lastDate: new Date(firstDate), status: "confirmed",
      dayOfMonth: data.frequency === "monthly" ? data.dayOfMonth : null,
      keywords, variableAmount: data.variableAmount, accountId,
      endDate: data.endDate ? new Date(data.endDate) : null,
    },
  });
  return getUserData();
}

export async function updateSeries(seriesId: string, input: SeriesForm): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const data = seriesForm.parse(input);
  const r = await prisma.recurring.findFirst({ where: { id: id.parse(seriesId), userId } });
  if (!r) throw new Error("NOT_FOUND");
  const accountId = (await resolveAccountId(userId, data.accountId ?? null)) ?? null;
  const today = localToday();
  const endDate = data.endDate ? new Date(data.endDate) : null;

  await prisma.$transaction(async (tx) => {
    await tx.recurring.update({
      where: { id: r.id },
      data: {
        type: data.type, label: data.label, category: data.category, amount: data.amount, frequency: data.frequency,
        dayOfMonth: data.frequency === "monthly" ? data.dayOfMonth : null,
        keywords: cleanKeywords(data.keywords), variableAmount: data.variableAmount, accountId, endDate,
      },
    });
    // Open occurrences from this month on follow the new amount and day.
    const open = await tx.occurrence.findMany({
      where: { recurringId: r.id, userId, status: "due", dueDate: { gte: new Date(`${today.slice(0, 7)}-01`) } },
    });
    for (const o of open) {
      const due = data.frequency === "monthly" && /^\d{4}-\d{2}$/.test(o.period) ? dateInMonth(o.period, data.dayOfMonth) : null;
      const dueDate = due ? new Date(due) : o.dueDate;
      const ended = endDate && dueDate > endDate;
      await tx.occurrence.update({
        where: { id: o.id },
        data: ended ? { status: "cancelled" } : { amount: data.amount, dueDate },
      });
    }
  });
  await syncOccurrences(userId, today);
  return getUserData();
}

/** Pause (no new occurrence; the open ones to come are cancelled, late ones stay) or resume. */
export async function setSeriesPaused(seriesId: string, paused: boolean): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const p = z.boolean().parse(paused);
  const today = new Date(localToday());
  const { count } = await prisma.recurring.updateMany({ where: { id: id.parse(seriesId), userId }, data: { paused: p } });
  if (count === 0) throw new Error("NOT_FOUND");
  await prisma.occurrence.updateMany({
    where: { recurringId: seriesId, userId, status: p ? "due" : "cancelled", dueDate: { gte: today } },
    data: { status: p ? "cancelled" : "due" },
  });
  await syncOccurrences(userId);
  return getUserData();
}

/** Stop the series: nothing expected after `endDate` (today by default). */
export async function stopSeries(seriesId: string, endDate?: string): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const end = new Date(endDate ? dateString.parse(endDate) : localToday());
  const { count } = await prisma.recurring.updateMany({ where: { id: id.parse(seriesId), userId }, data: { endDate: end } });
  if (count === 0) throw new Error("NOT_FOUND");
  await prisma.occurrence.updateMany({
    where: { recurringId: seriesId, userId, status: "due", dueDate: { gt: end } },
    data: { status: "cancelled" },
  });
  return getUserData();
}

// ── Occurrences ───────────────────────────────────────────────────────────────

async function ownOccurrence(userId: string, occurrenceId: string) {
  const o = await prisma.occurrence.findFirst({ where: { id: id.parse(occurrenceId), userId } });
  if (!o) throw new Error("NOT_FOUND");
  return o;
}

const paidInput = z.object({ method: z.enum(["bank", "cash"]), amount: money, date: dateString });

/**
 * Paid by hand. In cash: counts in no total and not in the balance. By bank:
 * the operation is looked for among the imports (now and at the next import).
 * The amount paid becomes the series' estimate.
 */
export async function markOccurrencePaid(occurrenceId: string, input: z.infer<typeof paidInput>): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const data = paidInput.parse(input);
  const o = await ownOccurrence(userId, occurrenceId);
  await prisma.$transaction(async (tx) => {
    await tx.occurrence.update({
      where: { id: o.id },
      data: { status: "paid", method: data.method, paidAmount: data.amount, paidOn: new Date(data.date), expenseId: null, incomeId: null },
    });
    await useAsEstimate(tx, userId, o.recurringId, data.amount);
  });
  if (data.method === "bank") await reconcile(userId);
  return getUserData();
}

/** Not expected this time (skipped). */
export async function cancelOccurrence(occurrenceId: string): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const o = await ownOccurrence(userId, occurrenceId);
  await prisma.occurrence.update({ where: { id: o.id }, data: { status: "cancelled" } });
  return getUserData();
}

/** Back to "to pay": undoes a payment or a cancellation. A linked operation is never proposed for it again. */
export async function reopenOccurrence(occurrenceId: string): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const o = await ownOccurrence(userId, occurrenceId);
  const linked = o.expenseId ?? o.incomeId;
  await prisma.occurrence.update({
    where: { id: o.id },
    data: {
      status: "due", method: null, paidAmount: null, paidOn: null, expenseId: null, incomeId: null,
      ...(linked && !o.rejected.includes(linked) ? { rejected: [...o.rejected, linked] } : {}),
    },
  });
  return getUserData();
}

/** The user confirms that this operation settles the occurrence. */
export async function linkOccurrence(occurrenceId: string, txId: string): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const o = await ownOccurrence(userId, occurrenceId);
  const r = await prisma.recurring.findFirstOrThrow({ where: { id: o.recurringId, userId } });
  const tid = id.parse(txId);
  const tx = r.type === "expense"
    ? await prisma.expense.findFirst({ where: { id: tid, userId, status: "Paid" }, select: { date: true, amount: true } })
    : await prisma.income.findFirst({ where: { id: tid, userId }, select: { date: true, amount: true } });
  if (!tx) throw new Error("NOT_FOUND");
  const already = await prisma.occurrence.findFirst({ where: { userId, OR: [{ expenseId: tid }, { incomeId: tid }] }, select: { id: true } });
  if (already) throw new Error("ALREADY_LINKED");
  await applyLink(userId, {
    occurrenceId: o.id, txId: tid, type: r.type, date: tx.date.toISOString().slice(0, 10), amount: Number(tx.amount),
  });
  return getUserData();
}

/** The user says this operation is not the payment: it is not proposed again. */
export async function rejectCandidate(occurrenceId: string, txId: string): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const o = await ownOccurrence(userId, occurrenceId);
  const tid = id.parse(txId);
  if (!o.rejected.includes(tid)) {
    await prisma.occurrence.update({ where: { id: o.id }, data: { rejected: [...o.rejected, tid] } });
  }
  return getUserData();
}

// ── Conversion of the "À payer - …" pending expenses ──────────────────────────

async function currentPlan(userId: string): Promise<ConversionLine[]> {
  const [expenses, recurrings, occurrences, tontines] = await Promise.all([
    // Pending lines, and the past year of operations the keywords are proposed from.
    prisma.expense.findMany({
      where: { userId, OR: [{ status: "Pending" }, { date: { gte: new Date(addDays(localToday(), -400)) } }] },
      include: { transfer: { select: { id: true, status: true } } },
    }),
    prisma.recurring.findMany({ where: { userId } }),
    prisma.occurrence.findMany({ where: { userId } }),
    prisma.tontine.findMany({ where: { userId } }),
  ]);
  return planConversion({
    expenses: expenses.map(serializeExpense),
    recurrings: recurrings.map(serializeRecurring),
    occurrences: occurrences.map(serializeOccurrence),
    tontines: tontines.map(serializeTontine),
  });
}

/** What the conversion would do. Changes nothing. */
export async function previewConversion(): Promise<ConversionLine[]> {
  const userId = await requireUserId();
  return currentPlan(userId);
}

type Snapshot = {
  expenses: {
    id: string; date: string; description: string; category: string; amount: number; status: "Paid" | "Pending";
    sharedPercent: number | null; accountId: string | null; createdAt: string;
  }[];
  createdRecurrings: string[];
  updatedRecurrings: { id: string; amount: number; dayOfMonth: number | null; keywords: string[] }[];
  createdOccurrences: string[];
  /** Open occurrences whose amount took the line's amount (as they were). */
  updatedOccurrences?: { id: string; amount: number }[];
};

/**
 * Apply the conversion the user saw: `expected` lists the expense ids of the
 * preview, so nothing else is converted if the data changed in between.
 * Each line's expense is removed (kept in the conversion record for undo).
 */
const keywordList = z.array(z.string().trim().min(1).max(60)).min(1).max(5);

export async function applyConversion(
  expected: string[],
  keywords: Record<string, string[]> = {},
): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const wanted = z.array(id).max(500).parse(expected);
  // Keywords edited in the preview, per line (expense id). Lowercase, no duplicates.
  const edited = new Map<string, string[]>(
    Object.entries(z.record(id, keywordList).parse(keywords))
      .map(([k, v]) => [k, [...new Set(v.map((x) => x.toLowerCase()))]]),
  );
  const lines = (await currentPlan(userId)).filter((l) => l.action.kind !== "skip");
  const ids = lines.map((l) => l.expenseId);
  if (ids.length === 0 || ids.length !== wanted.length || ids.some((x) => !wanted.includes(x))) throw new Error("STALE");

  await prisma.$transaction(async (tx) => {
    const rows = await tx.expense.findMany({ where: { userId, id: { in: ids }, status: "Pending" } });
    if (rows.length !== ids.length) throw new Error("STALE");
    const snap: Snapshot = {
      expenses: rows.map((e) => ({
        id: e.id, date: e.date.toISOString().slice(0, 10), description: e.description, category: e.category,
        amount: Number(e.amount), status: e.status, sharedPercent: e.sharedPercent, accountId: e.accountId,
        createdAt: e.createdAt.toISOString(),
      })),
      createdRecurrings: [],
      updatedRecurrings: [],
      createdOccurrences: [],
      updatedOccurrences: [],
    };

    for (const l of lines) {
      let recurringId: string | null = null;
      if (l.action.kind === "new") {
        const r = await tx.recurring.create({
          data: {
            userId, type: "expense", signature: l.action.signature, label: l.name, category: l.category, amount: l.amount,
            frequency: "monthly", lastDate: new Date(l.date), status: "confirmed", dayOfMonth: l.action.day,
            keywords: edited.get(l.expenseId) ?? l.action.keywords, accountId: l.accountId ?? null,
          },
        });
        snap.createdRecurrings.push(r.id);
        recurringId = r.id;
      } else if (l.action.kind === "attach") {
        const r = await tx.recurring.findFirstOrThrow({ where: { id: l.action.recurringId, userId } });
        snap.updatedRecurrings.push({ id: r.id, amount: Number(r.amount), dayOfMonth: r.dayOfMonth, keywords: r.keywords });
        await tx.recurring.update({
          where: { id: r.id },
          data: {
            amount: l.amount,
            ...(r.dayOfMonth ? {} : { dayOfMonth: Number(l.date.slice(8, 10)) }),
            ...(edited.has(l.expenseId)
              ? { keywords: edited.get(l.expenseId) }
              : r.keywords.length ? {} : { keywords: [baseSignature(r.signature)] }),
          },
        });
        recurringId = r.id;
      }
      if (recurringId) {
        const period = periodOf({ frequency: "monthly" }, l.date);
        const exists = await tx.occurrence.findUnique({ where: { recurringId_period: { recurringId, period } } });
        if (!exists) {
          const o = await tx.occurrence.create({
            data: { userId, recurringId, period, dueDate: new Date(l.date), amount: l.amount },
          });
          snap.createdOccurrences.push(o.id);
        }
        // Already planned at the old estimate (Free 19,99 → 29,99): the line's
        // amount wins for its month and the ones after.
        const open = await tx.occurrence.findMany({
          where: { userId, recurringId, status: "due", period: { gte: period }, NOT: { amount: l.amount } },
        });
        for (const o of open) {
          if (snap.createdOccurrences.includes(o.id)) continue;
          snap.updatedOccurrences!.push({ id: o.id, amount: Number(o.amount) });
          await tx.occurrence.update({ where: { id: o.id }, data: { amount: l.amount } });
        }
      }
    }

    await tx.expense.deleteMany({ where: { userId, id: { in: ids } } });
    await tx.legacyConversion.create({ data: { userId, snapshot: snap } });
  });

  await syncOccurrences(userId);
  return getUserData();
}

/** Put everything back as it was before the conversion. */
export async function undoConversion(conversionId: string): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const row = await prisma.legacyConversion.findFirst({ where: { id: id.parse(conversionId), userId } });
  if (!row) throw new Error("NOT_FOUND");
  const snap = row.snapshot as unknown as Snapshot;

  await prisma.$transaction(async (tx) => {
    await tx.occurrence.deleteMany({ where: { userId, id: { in: snap.createdOccurrences } } });
    await tx.recurring.deleteMany({ where: { userId, id: { in: snap.createdRecurrings } } });
    for (const o of snap.updatedOccurrences ?? []) {
      await tx.occurrence.updateMany({ where: { id: o.id, userId, status: "due" }, data: { amount: o.amount } });
    }
    for (const r of snap.updatedRecurrings) {
      await tx.recurring.updateMany({ where: { id: r.id, userId }, data: { amount: r.amount, dayOfMonth: r.dayOfMonth, keywords: r.keywords } });
    }
    // Accounts deleted since then: the expense goes back to the main account.
    const accounts = new Set((await tx.bankAccount.findMany({ where: { userId }, select: { id: true } })).map((a) => a.id));
    await tx.expense.createMany({
      data: snap.expenses.map((e) => ({
        id: e.id, userId, date: new Date(e.date), description: e.description, category: e.category, amount: e.amount,
        status: e.status, sharedPercent: e.sharedPercent, accountId: e.accountId && accounts.has(e.accountId) ? e.accountId : null,
        createdAt: new Date(e.createdAt),
      })),
      skipDuplicates: true,
    });
    await tx.legacyConversion.delete({ where: { id: row.id } });
  });
  return getUserData();
}

/** Keep the conversion: its record (and the possibility to undo it) is dropped. */
export async function keepConversion(conversionId: string): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  await prisma.legacyConversion.deleteMany({ where: { id: id.parse(conversionId), userId } });
  return getUserData();
}
