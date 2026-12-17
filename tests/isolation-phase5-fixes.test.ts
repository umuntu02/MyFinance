import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

import { prisma } from "@/lib/prisma";
import { addDays, localToday } from "@/lib/dates";
import { seedDefaultsForUser } from "@/lib/user-seed";
import { buildForecast } from "@/lib/forecast";
import { dateInMonth, findMatches, horizonOf, matchableTxs, nextMonth } from "@/lib/schedule";
import { syncOccurrences } from "@/lib/schedule-server";
import { roundDate, tontineForecastItems } from "@/lib/tontine";
import { createExpense } from "@/app/actions/expenses";
import { createAccount } from "@/app/actions/accounts";
import { importTransactions } from "@/app/actions/import";
import { createTontine } from "@/app/actions/tontines";
import { applyConversion, createSeries, loadSnapshot, previewConversion, undoConversion } from "@/app/actions/schedule";
import type { FinanceSnapshot } from "@/store/useFinanceStore";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { signInAs } from "./helpers/session";

// Fixes of the forecast page (phase 5.1), against the database: occurrences
// left late by the old keyword matching are settled on the next load, the
// month change, a double import, and the conversion (tontine round, keywords
// edited in the preview, exact undo). Fictitious data only.

const today = localToday();
const day = Number(today.slice(8, 10));
const month = today.slice(0, 7);
let ana: TestUser;
let ben: TestUser;
let cleo: TestUser;
let dan: TestUser;

beforeAll(async () => {
  [ana, ben, cleo, dan] = await Promise.all(["ana51", "ben51", "cleo51", "dan51"].map((l) => createTestUser(l)));
  for (const u of [ana, ben, cleo, dan]) {
    await seedDefaultsForUser(u.id);
    signInAs(u);
    await createAccount({ name: "Compte fictif", balance: 1000, balanceDate: "2026-01-01" });
  }
});

afterAll(async () => {
  signInAs(null);
  await removeUsers([ana, ben, cleo, dan]);
  await prisma.$disconnect();
});

const forecastOf = (s: FinanceSnapshot) =>
  buildForecast({
    today, accounts: s.bankAccounts, incomes: s.incomes, expenses: s.expenses, recurrings: s.recurrings, occurrences: s.occurrences,
    extra: tontineForecastItems(s.tontines, today, addDays(horizonOf(today), 1)),
  })!;

describe("occurrences left late by the old matching", () => {
  it("are settled on the next load", async () => {
    signInAs(ana);
    // A series confirmed from the bank labels, and its operation imported
    // while the keyword words had to be side by side (it stayed « En retard »).
    const label = "hostinger.com Larnak 06/12 - Hostinger";
    const r = await prisma.recurring.create({
      data: {
        userId: ana.id, type: "expense", signature: "hostinger larnak hostinger", label, category: "Other", amount: 25.79,
        frequency: "monthly", lastDate: new Date(today), status: "confirmed", dayOfMonth: day,
      },
    });
    await prisma.occurrence.create({ data: { userId: ana.id, recurringId: r.id, period: month, dueDate: new Date(today), amount: 25.79 } });
    const op = await prisma.expense.create({
      data: { userId: ana.id, date: new Date(today), description: label, category: "Other", amount: 25.79, status: "Paid" },
    });

    const s = await loadSnapshot();
    const mine = s.occurrences.filter((o) => o.recurringId === r.id);
    expect(mine.map((o) => [o.period, o.status, o.expenseId])).toEqual([
      [month, "paid", op.id], [nextMonth(month), "due", undefined],
    ]);
    // Shown under its short name.
    expect(forecastOf(s).items.find((i) => i.recurringId === r.id)?.label).toBe("Hostinger");
  });
});

describe("a double import", () => {
  it("settles the occurrence once and proposes nothing more", async () => {
    signInAs(ben);
    await createSeries({
      type: "expense", label: "Banque fictive", amount: 9.54, category: "Other", accountId: null, frequency: "monthly",
      dayOfMonth: day, keywords: ["crcam ille vilaine"], variableAmount: false, endDate: null, firstDate: today,
    });
    const row = { date: today, amount: 9.54, type: "expense" as const, description: "CRCAM D ILLE ET VILAINE", category: "Other" };
    await importTransactions([row]);
    const s = await importTransactions([row]);

    const ops = s.expenses.filter((e) => e.description === row.description);
    expect(ops).toHaveLength(2);
    const r = s.recurrings.find((x) => x.label === "Banque fictive")!;
    const mine = s.occurrences.filter((o) => o.recurringId === r.id);
    expect(mine.map((o) => [o.period, o.status])).toEqual([[month, "paid"], [nextMonth(month), "due"]]);
    expect(ops.map((e) => e.id)).toContain(mine[0].expenseId);
    // The second copy is neither linked nor proposed: the occurrence is settled.
    const { auto, ask } = findMatches({
      occurrences: s.occurrences, recurrings: s.recurrings, txs: matchableTxs(s.incomes, s.expenses, s.occurrences),
    });
    expect([auto, ask]).toEqual([[], []]);
  });
});

describe("from January to February", () => {
  it("plans each month once, keeps January late, clamps the 31st", async () => {
    const r = await prisma.recurring.create({
      data: {
        userId: cleo.id, type: "expense", signature: "loyer fictif", label: "Loyer fictif", category: "Housing", amount: 800,
        frequency: "monthly", lastDate: new Date("2027-01-31"), status: "confirmed", dayOfMonth: 31, keywords: ["loyer fictif"],
      },
    });
    for (const d of ["2027-01-31", "2027-01-31", "2027-02-01", "2027-02-01"]) await syncOccurrences(cleo.id, d);
    const rows = await prisma.occurrence.findMany({ where: { recurringId: r.id }, orderBy: { dueDate: "asc" } });
    expect(rows.map((o) => [o.period, o.dueDate.toISOString().slice(0, 10), o.status])).toEqual([
      ["2027-01", "2027-01-31", "due"], ["2027-02", "2027-02-28", "due"], ["2027-03", "2027-03-31", "due"],
    ]);
  });
});

describe("conversion", () => {
  it("links the tontine round, keeps the edited keywords, and is undone exactly", async () => {
    signInAs(dan);
    const tontine = await createTontine({
      name: "Tontine", contribution: 500, frequency: "monthly", startDate: today,
      participants: ["Ally", "Moi", "Yannick"], myTurn: 2, repeat: false,
    });
    const round3 = roundDate(tontine, 3);
    const lastMonth = dateInMonth(prevMonth(month), day);
    await createExpense({ date: lastMonth, description: "AMZ DIGITAL FR", category: "Subscriptions", amount: 1.99, status: "Paid" });
    const amazon = await createExpense({ date: today, description: "À payer - Amazon Digital", category: "Subscriptions", amount: 1.99, status: "Pending" });
    const yannick = await createExpense({ date: round3, description: "À payer - Tontine Yannick", category: "Family", amount: 500, status: "Pending" });

    // Before the conversion the 500 € are counted once.
    const before = await loadSnapshot();
    const fiveHundred = (s: FinanceSnapshot) =>
      forecastOf(s).items.filter((i) => i.amount === -500 && i.date === round3).map((i) => i.source);
    if (round3 <= horizonOf(today)) expect(fiveHundred(before)).toEqual(["tontine"]);

    const lines = await previewConversion();
    expect(lines.map((l) => [l.name, l.action])).toEqual([
      ["Amazon Digital", { kind: "new", signature: "amazon digital", keywords: ["amz digital"], day }],
      ["Tontine Yannick", { kind: "tontine", tontineId: tontine.id, tontineName: "Tontine", round: 3, beneficiary: "Yannick" }],
    ]);

    const s = await applyConversion([amazon.id, yannick.id], { [amazon.id]: ["AMZ Digital", "amz digital", "amazon"] });
    const series = s.recurrings.find((r) => r.label === "Amazon Digital")!;
    expect(series.keywords).toEqual(["amz digital", "amazon"]);
    expect(s.expenses.some((e) => e.id === amazon.id || e.id === yannick.id)).toBe(false);
    expect(s.tontines.find((t) => t.id === tontine.id)?.paidRounds).toEqual([]);
    if (round3 <= horizonOf(today)) expect(fiveHundred(s)).toEqual(["tontine"]);

    const back = await undoConversion(s.conversion!.id);
    expect(back.recurrings.some((r) => r.label === "Amazon Digital")).toBe(false);
    expect(back.occurrences).toEqual([]);
    expect(back.expenses.filter((e) => e.status === "Pending").map((e) => [e.id, e.date, e.description, e.amount]).sort()).toEqual([
      [amazon.id, today, "À payer - Amazon Digital", 1.99],
      [yannick.id, round3, "À payer - Tontine Yannick", 500],
    ].sort());
    expect(back.conversion).toBeNull();
  });
});

function prevMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
