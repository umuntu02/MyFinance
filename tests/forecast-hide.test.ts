import { describe, expect, it } from "vitest";

import { parisToday } from "@/lib/dates";
import { buildForecast, canHide, forecastItemKey, type ForecastItem } from "@/lib/forecast";
import { tontineForecastItems } from "@/lib/tontine";
import type { BankAccount, Expense, Occurrence, Recurring, Tontine } from "@/types";

// Hiding next month's items on the forecast (phase 5.2). Hiding is a display
// choice computed when the page is drawn: nothing is deleted, paid or paused,
// and everything comes back on the 1st of the month (Europe/Paris).
// Fictitious data only.

const rec = (over: Partial<Recurring>): Recurring => ({
  id: "r", type: "expense", signature: "x", label: "X", category: "Other", amount: 10, frequency: "monthly",
  lastDate: "2026-11-01", status: "confirmed", keywords: [], variableAmount: false, paused: false, ...over,
});
const occ = (over: Partial<Occurrence>): Occurrence => ({
  id: "o", recurringId: "r", period: "2026-12", dueDate: "2026-12-18", amount: 10, status: "due", rejected: [], ...over,
});
const main: BankAccount = { id: "a1", name: "Compte principal", isMain: true, balance: 1000, balanceDate: "2026-12-16" };

const recurrings = [
  rec({ id: "rent", label: "Loyer", amount: 800 }),
  rec({ id: "gh", label: "GitHub", amount: 3.89 }),
  rec({ id: "isp", label: "Internet", amount: 300 }),
];
const occurrences = [
  occ({ id: "late", recurringId: "isp", period: "2026-11", dueDate: "2026-11-20", amount: 300 }), // late
  occ({ id: "gh12", recurringId: "gh", dueDate: "2026-12-18", amount: 3.89 }),
  occ({ id: "rent01", recurringId: "rent", period: "2027-01", dueDate: "2027-01-01", amount: 800 }),
  occ({ id: "gh01", recurringId: "gh", period: "2027-01", dueDate: "2027-01-18", amount: 3.89 }),
];
const pending: Expense = { id: "p", date: "2027-01-09", amount: 4.8, description: "À payer - IONOS", category: "Other", status: "Pending" };

const build = (today: string, hide?: { now: string; months: string[]; keys: string[] }, extra: ForecastItem[] = []) =>
  buildForecast({ today, accounts: [main], incomes: [], expenses: [pending], recurrings, occurrences, extra, hide })!;

describe("Europe/Paris calendar", () => {
  it("is already the 1st of January in Paris at 23:30 UTC on 31 December", () => {
    expect(parisToday(new Date("2026-12-31T22:59:00Z"))).toBe("2026-12-31");
    expect(parisToday(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
    expect(parisToday(new Date("2027-07-31T22:30:00Z"))).toBe("2027-08-01"); // summer time
  });

  it("only items of a later month can be hidden: never the current month, never a late item", () => {
    expect(canHide("2027-01-01", "2026-12-31")).toBe(true);
    expect(canHide("2026-12-31", "2026-12-17")).toBe(false);
    expect(canHide("2026-11-20", "2026-12-17")).toBe(false);
    expect(canHide("2027-01-18", "2027-01-01")).toBe(false);
  });
});

describe("hiding next month", () => {
  it("counts everything when nothing is hidden", () => {
    const f = build("2026-12-17");
    expect(f.months.map((m) => [m.month, m.subtotal, m.endBalance, m.items.length, m.hidden.length])).toEqual([
      ["2026-12", -303.89, 696.11, 2, 0],
      ["2027-01", -808.69, -112.58, 3, 0],
    ]);
    expect([f.endBalance, f.negativeOn, f.hiddenCount, f.hiddenTotal]).toEqual([-112.58, "2027-01-01", 0, 0]);
  });

  it("leaves one hidden item out of the subtotal, the balance and the negative alert", () => {
    const f = build("2026-12-17", { now: "2026-12-17", months: [], keys: ["occ:rent01"] });
    const jan = f.months[1];
    expect(jan.items.map((i) => i.label)).toEqual(["À payer - IONOS", "GitHub"]);
    expect(jan.hidden.map((i) => [i.label, i.amount, i.hidden])).toEqual([["Loyer", -800, true]]);
    expect([jan.subtotal, jan.endBalance, jan.hiddenTotal, jan.wholeHidden]).toEqual([-8.69, 687.42, -800, false]);
    expect([f.endBalance, f.negativeOn, f.minBalance, f.hiddenCount, f.hiddenTotal]).toEqual([687.42, null, 687.42, 1, -800]);
    // The current month is unchanged.
    expect([f.months[0].subtotal, f.months[0].endBalance, f.toPay]).toEqual([-303.89, 696.11, 303.89]);
  });

  it("hides the whole month, items of every kind", () => {
    const f = build("2026-12-17", { now: "2026-12-17", months: ["2027-01"], keys: [] });
    const jan = f.months[1];
    expect([jan.items.length, jan.hidden.length, jan.subtotal, jan.endBalance, jan.hiddenTotal, jan.wholeHidden]).toEqual([0, 3, 0, 696.11, -808.69, true]);
    expect([f.endBalance, f.negativeOn, f.hiddenCount, f.hiddenTotal]).toEqual([696.11, null, 3, -808.69]);
  });

  it("never hides the current month or a late item, whatever is asked", () => {
    const f = build("2026-12-17", { now: "2026-12-17", months: ["2026-12", "2026-11"], keys: ["occ:late", "occ:gh12"] });
    expect(f.months[0].items.map((i) => i.occurrenceId)).toEqual(["late", "gh12"]);
    expect(f.hiddenCount).toBe(0);
  });

  it("brings everything back on the 1st of the month in Paris, without any action", () => {
    const hide = { months: ["2027-01"], keys: ["occ:rent01"] };
    // 31 December, 23:00 in Paris: still hidden.
    expect(build("2026-12-31", { now: parisToday(new Date("2026-12-31T22:00:00Z")), ...hide }).hiddenCount).toBe(3);
    // 1 January, 00:30 in Paris (still 31 December in UTC): back, and counted.
    const now = parisToday(new Date("2026-12-31T23:30:00Z"));
    const f = build("2026-12-31", { now, ...hide });
    expect([f.hiddenCount, f.months[1].items.length, f.endBalance]).toEqual([0, 3, -112.58]);
    // From the page of 1 January, January is the current month: nothing to hide.
    expect(build("2027-01-01", { now: "2027-01-01", ...hide }).hiddenCount).toBe(0);
  });

  it("hides a tontine round, and gives each item a stable key", () => {
    const tontine: Tontine = {
      id: "t", name: "Tontine", contribution: 500, frequency: "monthly", startDate: "2026-11-05",
      participants: ["Ally", "Moi", "Yannick"], myTurn: 2, repeat: false, paidRounds: [1], receivedCycles: [1],
    };
    const extra = tontineForecastItems([tontine], "2026-12-17", "2027-02-01");
    expect(extra.map(forecastItemKey)).toEqual(["tontine:t:3"]);
    const shown = build("2026-12-17", undefined, extra);
    const hidden = build("2026-12-17", { now: "2026-12-17", months: [], keys: ["tontine:t:3"] }, extra);
    expect(shown.endBalance).toBe(-612.58);
    expect([hidden.endBalance, hidden.hiddenCount, hidden.hiddenTotal]).toEqual([-112.58, 1, -500]);
    expect(build("2026-12-17").months[1].items.map(forecastItemKey)).toEqual(["occ:rent01", "pending:p", "occ:gh01"]);
  });
});
