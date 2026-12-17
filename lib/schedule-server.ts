import { prisma } from "@/lib/prisma";
import { localToday, addDays } from "@/lib/dates";
import { findMatches, matchableTxs, MATCH_DAYS, plannedOccurrences, type Link } from "@/lib/schedule";
import { serializeExpense, serializeIncome, serializeOccurrence, serializeRecurring } from "@/lib/serialize";

// ─────────────────────────────────────────────────────────────────────────────
// Scheduled payments, server side (phase 5). Always scoped to one userId that
// the caller took from the session. Both functions are idempotent: they can
// run on every load and after every import.
// ─────────────────────────────────────────────────────────────────────────────

/** Create this month's missing occurrences of the user's confirmed series (unique period: no duplicate). */
export async function syncOccurrences(userId: string, today = localToday()): Promise<void> {
  const rows = await prisma.recurring.findMany({ where: { userId, status: "confirmed", paused: false } });
  const data = rows.flatMap((row) => {
    const r = serializeRecurring(row);
    return plannedOccurrences(r, today).map((p) => ({
      userId, recurringId: r.id, period: p.period, dueDate: new Date(p.dueDate), amount: p.amount,
    }));
  });
  if (data.length) await prisma.occurrence.createMany({ data, skipDuplicates: true });
  await reconcile(userId, today);
}

/**
 * Link the occurrences waiting for an operation to the imported operation
 * that settles them, when the pair is unambiguous (lib/schedule findMatches).
 * The amount paid becomes the series' estimate. Returns the links made.
 */
export async function reconcile(userId: string, today = localToday()): Promise<Link[]> {
  const waiting = await prisma.occurrence.findMany({
    where: {
      userId, expenseId: null, incomeId: null,
      OR: [{ status: "due" }, { status: "paid", method: "bank" }],
    },
  });
  if (waiting.length === 0) return [];
  const occurrences = waiting.map(serializeOccurrence);
  const dates = occurrences.map((o) => o.dueDate).sort();
  const window = { gte: new Date(addDays(dates[0], -MATCH_DAYS)), lte: new Date(addDays(dates[dates.length - 1], MATCH_DAYS)) };

  const [recurrings, incomes, expenses, linked] = await Promise.all([
    prisma.recurring.findMany({ where: { userId, id: { in: [...new Set(occurrences.map((o) => o.recurringId))] } } }),
    prisma.income.findMany({ where: { userId, date: window }, include: { transfer: { select: { id: true, status: true } } } }),
    prisma.expense.findMany({ where: { userId, date: window, status: "Paid" }, include: { transfer: { select: { id: true, status: true } } } }),
    prisma.occurrence.findMany({
      where: { userId, OR: [{ expenseId: { not: null } }, { incomeId: { not: null } }] },
      select: { expenseId: true, incomeId: true },
    }),
  ]);
  const linkedOcc = linked.map((l) => ({ expenseId: l.expenseId ?? undefined, incomeId: l.incomeId ?? undefined }));
  const txs = matchableTxs(incomes.map(serializeIncome), expenses.map(serializeExpense), linkedOcc);
  const { auto } = findMatches({ occurrences, recurrings: recurrings.map(serializeRecurring), txs });

  const done: Link[] = [];
  for (const link of auto) {
    try {
      await applyLink(userId, link, today);
      done.push(link);
    } catch {
      // Linked meanwhile (unique operation): leave it for the next run.
    }
  }
  return done;
}

/** Mark the occurrence paid by the operation, and take its amount as the series' estimate. */
export async function applyLink(userId: string, link: Link, today = localToday()): Promise<void> {
  const occ = await prisma.occurrence.findFirst({ where: { id: link.occurrenceId, userId } });
  if (!occ) throw new Error("NOT_FOUND");
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.occurrence.updateMany({
      where: { id: occ.id, userId, expenseId: null, incomeId: null },
      data: {
        status: "paid", method: "bank", paidAmount: link.amount, paidOn: new Date(link.date),
        ...(link.type === "expense" ? { expenseId: link.txId } : { incomeId: link.txId }),
      },
    });
    if (count === 0) throw new Error("ALREADY_LINKED");
    await useAsEstimate(tx, userId, occ.recurringId, link.amount, today);
  });
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** The last amount paid becomes the estimate of the series and of its open occurrences to come. */
export async function useAsEstimate(tx: Tx, userId: string, recurringId: string, amount: number, today = localToday()) {
  await tx.recurring.updateMany({ where: { id: recurringId, userId }, data: { amount } });
  await tx.occurrence.updateMany({
    where: { recurringId, userId, status: "due", dueDate: { gte: new Date(today) } },
    data: { amount },
  });
}
