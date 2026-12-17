import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

import { prisma } from "@/lib/prisma";
import { localToday } from "@/lib/dates";
import { dateInMonth, nextMonth } from "@/lib/schedule";
import { seedDefaultsForUser } from "@/lib/user-seed";
import { createExpense } from "@/app/actions/expenses";
import { createAccount } from "@/app/actions/accounts";
import { importTransactions } from "@/app/actions/import";
import {
  applyConversion, cancelOccurrence, createSeries, keepConversion, linkOccurrence, loadSnapshot, markOccurrencePaid,
  previewConversion, rejectCandidate, reopenOccurrence, setSeriesPaused, stopSeries, undoConversion, updateSeries,
  type SeriesForm,
} from "@/app/actions/schedule";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { signInAs } from "./helpers/session";

// Phase 5: scheduled payments are private, created once per series and
// month, settled by the matching import without duplicates, and the
// conversion of the « À payer » expenses can be undone exactly.
// Fictitious data only.

const today = localToday();
const day = Number(today.slice(8, 10));
// The forecast plans this month and the next one.
const nextYm = nextMonth(today.slice(0, 7));
const nextDue = dateInMonth(nextYm, day);
let alice: TestUser;
let bob: TestUser;

const series = (over: Partial<SeriesForm>): SeriesForm => ({
  type: "expense", label: "Abonnement fictif", amount: 10, category: "Other", accountId: null, frequency: "monthly",
  dayOfMonth: day, keywords: [], variableAmount: false, endDate: null, firstDate: today, ...over,
});

async function occurrencesOf(label: string) {
  const s = await loadSnapshot();
  const r = s.recurrings.find((x) => x.label === label);
  if (!r) throw new Error(`no series ${label}`);
  return { r, list: s.occurrences.filter((o) => o.recurringId === r.id), snapshot: s };
}

beforeAll(async () => {
  alice = await createTestUser("alice5");
  bob = await createTestUser("bob5");
  for (const u of [alice, bob]) await seedDefaultsForUser(u.id);
  signInAs(alice);
  await createAccount({ name: "Compte fictif", balance: 1000, balanceDate: "2026-01-01" });
});

afterAll(async () => {
  signInAs(null);
  await removeUsers([alice, bob]);
  await prisma.$disconnect();
});

describe("occurrences", () => {
  it("are created once per series and month, whatever the number of loads", async () => {
    signInAs(alice);
    await createSeries(series({ label: "GitHub fictif", amount: 3.89, keywords: ["github"] }));
    await loadSnapshot();
    const { r, list } = await occurrencesOf("GitHub fictif");
    expect(list.map((o) => [o.period, o.dueDate, o.amount, o.status])).toEqual([
      [today.slice(0, 7), today, 3.89, "due"], [nextYm, nextDue, 3.89, "due"],
    ]);
    // The database refuses a second one for the same month.
    await expect(prisma.occurrence.create({
      data: { userId: alice.id, recurringId: r.id, period: today.slice(0, 7), dueDate: new Date(today), amount: 1 },
    })).rejects.toThrow();
  });

  it("are settled by the matching import, without a duplicate expense", async () => {
    signInAs(alice);
    const s = await importTransactions([
      { date: today, amount: 3.89, type: "expense", description: "CB GITHUB.COM 4521 REF 998877", category: "Other" },
    ]);
    const { list } = await occurrencesOf("GitHub fictif");
    const github = s.expenses.filter((e) => e.description.includes("GITHUB"));
    expect(github).toHaveLength(1);
    expect(list.map((o) => [o.period, o.status, o.method, o.expenseId])).toEqual([
      [today.slice(0, 7), "paid", "bank", github[0].id], [nextYm, "due", undefined, undefined],
    ]);
  });

  it("asks before linking a very different amount, then takes it as the estimate", async () => {
    signInAs(alice);
    await createSeries(series({ label: "Free fictif", amount: 19.99, keywords: ["free mobile"] }));
    const s = await importTransactions([
      { date: today, amount: 29.99, type: "expense", description: "PRLV SEPA FREE MOBILE 123", category: "Other" },
    ]);
    const tx = s.expenses.find((e) => e.description.includes("FREE MOBILE"))!;
    let { list } = await occurrencesOf("Free fictif");
    expect(list[0].status).toBe("due");
    await rejectCandidate(list[0].id, tx.id);
    expect((await occurrencesOf("Free fictif")).list[0].rejected).toEqual([tx.id]);
    await linkOccurrence(list[0].id, tx.id);
    const after = await occurrencesOf("Free fictif");
    list = after.list;
    expect([list[0].status, list[0].paidAmount, after.r.amount]).toEqual(["paid", 29.99, 29.99]);
  });

  it("can be paid in cash (no expense, no total), reopened and cancelled", async () => {
    signInAs(alice);
    await createSeries(series({ label: "Marché fictif", amount: 40 }));
    const before = (await loadSnapshot()).expenses.length;
    let { list } = await occurrencesOf("Marché fictif");
    await markOccurrencePaid(list[0].id, { method: "cash", amount: 42, date: today });
    const paid = await occurrencesOf("Marché fictif");
    expect([paid.list[0].status, paid.list[0].method, paid.r.amount]).toEqual(["paid", "cash", 42]);
    expect(paid.snapshot.expenses.length).toBe(before);
    await reopenOccurrence(list[0].id);
    ({ list } = await occurrencesOf("Marché fictif"));
    expect([list[0].status, list[0].method]).toEqual(["due", undefined]);
    await cancelOccurrence(list[0].id);
    expect((await occurrencesOf("Marché fictif")).list[0].status).toBe("cancelled");
  });

  it("follows pause, edits and stop", async () => {
    signInAs(alice);
    await createSeries(series({ label: "Salle fictive", amount: 20 }));
    let { r, list } = await occurrencesOf("Salle fictive");
    await setSeriesPaused(r.id, true);
    ({ r, list } = await occurrencesOf("Salle fictive"));
    expect([r.paused, list[0].status]).toEqual([true, "cancelled"]);
    await setSeriesPaused(r.id, false);
    await updateSeries(r.id, series({ label: "Salle fictive", amount: 25 }));
    ({ r, list } = await occurrencesOf("Salle fictive"));
    expect([r.paused, list[0].status, list[0].amount]).toEqual([false, "due", 25]);
    await stopSeries(r.id);
    ({ r, list } = await occurrencesOf("Salle fictive"));
    expect(r.endDate).toBe(today);
  });

  it("are private to their owner", async () => {
    signInAs(alice);
    const { r, list } = await occurrencesOf("Salle fictive");
    signInAs(bob);
    expect((await loadSnapshot()).occurrences).toEqual([]);
    await expect(markOccurrencePaid(list[0].id, { method: "cash", amount: 1, date: today })).rejects.toThrow("NOT_FOUND");
    await expect(cancelOccurrence(list[0].id)).rejects.toThrow("NOT_FOUND");
    await expect(updateSeries(r.id, series({}))).rejects.toThrow("NOT_FOUND");
    await expect(setSeriesPaused(r.id, true)).rejects.toThrow("NOT_FOUND");
  });
});

describe("conversion of the « À payer » expenses", () => {
  it("shows what will change, converts without duplicates, and can be undone exactly", async () => {
    signInAs(alice);
    await createSeries(series({ label: "Opérateur fictif", amount: 19.99, keywords: ["operateur fictif"] }));
    const phone = await createExpense({ date: today, description: "À payer - Operateur fictif", category: "Other", amount: 29.99, status: "Pending" });
    const ionos = await createExpense({ date: today, description: "À payer - IONOS fictif", category: "Other", amount: 4.8, status: "Pending" });
    const tontine = await createExpense({ date: today, description: "À payer - Tontine Fictive", category: "Other", amount: 500, status: "Pending" });
    const gift = await createExpense({ date: today, description: "Cadeau fictif", category: "Other", amount: 30, status: "Pending" });

    const lines = await previewConversion();
    expect(lines.map((l) => [l.name, l.action.kind, Boolean(l.existing)])).toEqual([
      ["IONOS fictif", "new", false], ["Operateur fictif", "attach", true], ["Tontine Fictive", "skip", false],
    ]);
    await expect(applyConversion([gift.id])).rejects.toThrow("STALE");

    const s = await applyConversion([ionos.id, phone.id]);
    // The month's occurrence already planned takes the new amount.
    expect((await occurrencesOf("Opérateur fictif")).list.map((o) => o.amount)).toEqual([29.99, 29.99]);
    expect(s.expenses.some((e) => e.id === ionos.id)).toBe(false);
    expect(s.expenses.some((e) => e.id === tontine.id || e.id === gift.id)).toBe(true);
    const r = s.recurrings.find((x) => x.label === "IONOS fictif")!;
    expect([r.status, r.amount, r.dayOfMonth, r.keywords]).toEqual(["confirmed", 4.8, day, ["ionos fictif"]]);
    expect(s.occurrences.filter((o) => o.recurringId === r.id).map((o) => [o.dueDate, o.amount])).toEqual([[today, 4.8], [nextDue, 4.8]]);
    expect(s.conversion).toMatchObject({ expenses: 2, charges: 1, occurrences: 1 });
    // Nothing left to convert: a second run changes nothing.
    await expect(applyConversion([ionos.id, phone.id])).rejects.toThrow("STALE");

    // Another user cannot undo it.
    signInAs(bob);
    await expect(undoConversion(s.conversion!.id)).rejects.toThrow("NOT_FOUND");

    signInAs(alice);
    const back = await undoConversion(s.conversion!.id);
    const restored = back.expenses.find((e) => e.id === ionos.id);
    expect(restored).toMatchObject({ date: today, description: "À payer - IONOS fictif", amount: 4.8, status: "Pending" });
    expect(back.recurrings.some((x) => x.label === "IONOS fictif")).toBe(false);
    expect(back.expenses.some((e) => e.id === phone.id)).toBe(true);
    const op = await occurrencesOf("Opérateur fictif");
    expect([op.r.amount, op.list[0].amount]).toEqual([19.99, 19.99]);
    expect(back.conversion).toBeNull();

    // Convert again and keep it: the undo record goes.
    const again = await applyConversion([ionos.id, phone.id]);
    expect((await keepConversion(again.conversion!.id)).conversion).toBeNull();
  });
});
