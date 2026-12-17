import { describe, expect, it } from "vitest";

import { signatureFor } from "@/lib/categorize";
import { buildForecast } from "@/lib/forecast";
import { findRecurringCandidates } from "@/lib/recurring";
import {
  dateInMonth, findMatches, legacyName, matchableTxs, nextDueDate, planConversion, plannedOccurrences,
} from "@/lib/schedule";
import { thisMonthExpenses, totalExpenses } from "@/lib/selectors";
import type { BankAccount, Expense, Income, Occurrence, Recurring } from "@/types";

// Phase 5: scheduled payments. Fictitious data only.

const exp = (id: string, date: string, amount: number, description: string, extra: Partial<Expense> = {}): Expense => ({
  id, date, amount, description, category: "Other", status: "Paid", ...extra,
});
const inc = (id: string, date: string, amount: number, source: string, extra: Partial<Income> = {}): Income => ({
  id, date, amount, source, category: "Salary", ...extra,
});
const rec = (over: Partial<Recurring>): Recurring => ({
  id: "r", type: "expense", signature: "x", label: "X", category: "Other", amount: 10, frequency: "monthly",
  lastDate: "2026-11-01", status: "confirmed", keywords: [], variableAmount: false, paused: false, ...over,
});
const occ = (over: Partial<Occurrence>): Occurrence => ({
  id: "o", recurringId: "r", period: "2026-12", dueDate: "2026-12-18", amount: 10, status: "due", rejected: [], ...over,
});
const main: BankAccount = { id: "a1", name: "Compte principal", isMain: true, balance: 1000, balanceDate: "2026-12-16" };

describe("dates of a series", () => {
  it("uses the last day when the usual day does not exist", () => {
    expect(dateInMonth("2027-02", 31)).toBe("2027-02-28");
    expect(dateInMonth("2028-02", 30)).toBe("2028-02-29");
    expect(dateInMonth("2026-04", 31)).toBe("2026-04-30");
    expect(dateInMonth("2026-12", 31)).toBe("2026-12-31");
  });

  it("plans one occurrence in the current month and one in the next, from the anchor on, while active", () => {
    const r = rec({ dayOfMonth: 31, lastDate: "2026-10-31" });
    expect(plannedOccurrences(r, "2027-02-10")).toEqual([
      { period: "2027-02", dueDate: "2027-02-28", amount: 10 }, { period: "2027-03", dueDate: "2027-03-31", amount: 10 },
    ]);
    // Anchor next month (first payment in January): January only.
    expect(plannedOccurrences(rec({ dayOfMonth: 1, lastDate: "2027-01-01" }), "2026-12-17")).toEqual([
      { period: "2027-01", dueDate: "2027-01-01", amount: 10 },
    ]);
    // Day already past this month: still planned (it will be late unless paid).
    expect(plannedOccurrences(rec({ dayOfMonth: 4, lastDate: "2026-11-04" }), "2026-12-17")).toEqual([
      { period: "2026-12", dueDate: "2026-12-04", amount: 10 }, { period: "2027-01", dueDate: "2027-01-04", amount: 10 },
    ]);
    expect(plannedOccurrences(rec({ paused: true }), "2026-12-17")).toEqual([]);
    expect(plannedOccurrences(rec({ status: "dismissed" }), "2026-12-17")).toEqual([]);
    expect(plannedOccurrences(rec({ dayOfMonth: 20, endDate: "2026-12-19" }), "2026-12-17")).toEqual([]);
  });

  it("plans the weekly occurrences of this month and the next", () => {
    const r = rec({ frequency: "weekly", lastDate: "2026-11-26" });
    expect(plannedOccurrences(r, "2026-12-17").map((p) => p.dueDate)).toEqual([
      "2026-12-03", "2026-12-10", "2026-12-17", "2026-12-24", "2026-12-31",
      "2027-01-07", "2027-01-14", "2027-01-21", "2027-01-28",
    ]);
  });

  it("gives the next expected date", () => {
    expect(nextDueDate(rec({ dayOfMonth: 4 }), "2026-12-17")).toBe("2027-01-04");
    expect(nextDueDate(rec({ dayOfMonth: 22 }), "2026-12-17")).toBe("2026-12-22");
    expect(nextDueDate(rec({ dayOfMonth: 31 }), "2027-01-31")).toBe("2027-02-28");
    expect(nextDueDate(rec({ dayOfMonth: 22, endDate: "2026-12-20" }), "2026-12-17")).toBeNull();
    // December already paid: next is January.
    expect(nextDueDate(rec({ dayOfMonth: 18 }), "2026-12-17", "2026-12-18")).toBe("2027-01-18");
  });
});

describe("matching imported operations", () => {
  const github = rec({ id: "gh", label: "GitHub", signature: "github", keywords: ["github"], amount: 3.89 });
  const free = rec({ id: "fr", label: "Free Mobile", signature: "free mobile", keywords: ["free mobile"], amount: 19.99 });
  const apple1 = rec({ id: "ap1", label: "Apple", signature: "apple", keywords: ["apple"], amount: 22.99 });
  const apple2 = rec({ id: "ap2", label: "Apple", signature: "apple #2", keywords: ["apple"], amount: 16.99 });

  it("links a unique pair: keywords, date within 5 days, close amount", () => {
    const o = occ({ id: "o1", recurringId: "gh", dueDate: "2026-12-18", amount: 3.89 });
    const txs = matchableTxs([], [
      exp("e1", "2026-12-20", 3.89, "CB GITHUB.COM 123456 SAN FRANCISCO"),
      exp("e2", "2026-12-26", 3.89, "CB GITHUB.COM 654321"), // 8 days off
      exp("e3", "2026-12-19", 3.89, "CB GITLAB"),
    ], []);
    expect(findMatches({ occurrences: [o], recurrings: [github], txs })).toEqual({
      auto: [{ occurrenceId: "o1", txId: "e1", type: "expense", date: "2026-12-20", amount: 3.89 }],
      ask: [],
    });
  });

  it("asks when the amount is far off, unless the series is variable", () => {
    const o = occ({ id: "o2", recurringId: "fr", dueDate: "2026-12-25", amount: 19.99 });
    const txs = matchableTxs([], [exp("e4", "2026-12-24", 29.99, "PRLV SEPA FREE MOBILE 777")], []);
    const fixed = findMatches({ occurrences: [o], recurrings: [free], txs });
    expect(fixed.auto).toEqual([]);
    expect(fixed.ask[0].candidates.map((c) => [c.txId, c.strong])).toEqual([["e4", false]]);
    const variable = findMatches({ occurrences: [o], recurrings: [{ ...free, variableAmount: true }], txs });
    expect(variable.auto.map((l) => l.txId)).toEqual(["e4"]);
  });

  it("tells two Apple subscriptions of the same day apart by their amounts", () => {
    const occs = [
      occ({ id: "a1", recurringId: "ap1", dueDate: "2026-12-04", amount: 22.99 }),
      occ({ id: "a2", recurringId: "ap2", dueDate: "2026-12-04", amount: 16.99 }),
    ];
    const txs = matchableTxs([], [exp("e5", "2026-12-04", 22.99, "APPLE.COM/BILL"), exp("e6", "2026-12-05", 16.99, "APPLE.COM/BILL")], []);
    const m = findMatches({ occurrences: occs, recurrings: [apple1, apple2], txs });
    expect(m.auto.map((l) => [l.occurrenceId, l.txId])).toEqual([["a1", "e5"], ["a2", "e6"]]);
    expect(m.ask).toEqual([]);
  });

  it("never proposes an operation already linked, rejected, a transfer or pending", () => {
    const o = occ({ id: "o3", recurringId: "gh", amount: 3.89, rejected: ["r1"] });
    const txs = matchableTxs([], [
      exp("l1", "2026-12-18", 3.89, "GITHUB"),
      exp("r1", "2026-12-18", 3.89, "GITHUB"),
      exp("t1", "2026-12-18", 3.89, "GITHUB", { transferId: "tr" }),
      exp("p1", "2026-12-18", 3.89, "GITHUB", { status: "Pending" }),
    ], [{ expenseId: "l1" }]);
    expect(findMatches({ occurrences: [o], recurrings: [github], txs })).toEqual({ auto: [], ask: [] });
  });

  it("links a salary to the income", () => {
    const salary = rec({ id: "sal", type: "income", label: "Salaire", signature: "salaire acme", amount: 2100, variableAmount: true });
    const o = occ({ id: "o4", recurringId: "sal", dueDate: "2026-12-28", amount: 2100 });
    const txs = matchableTxs([inc("i1", "2026-12-26", 2180, "VIR SALAIRE ACME DEC")], [], []);
    expect(findMatches({ occurrences: [o], recurrings: [salary], txs }).auto.map((l) => [l.txId, l.type])).toEqual([["i1", "income"]]);
  });
});

describe("forecast until the end of next month", () => {
  const recs = [
    rec({ id: "gh", label: "GitHub", amount: 3.89 }),
    rec({ id: "rent", label: "Loyer", amount: 800 }),
    rec({ id: "sal", type: "income", label: "Salaire", amount: 2000 }),
    rec({ id: "cash", label: "Marché", amount: 40 }),
    rec({ id: "bank", label: "Assurance", amount: 25 }),
  ];
  const occurrences = [
    occ({ id: "late", recurringId: "rent", period: "2026-11", dueDate: "2026-11-30", amount: 800 }),
    occ({ id: "gh12", recurringId: "gh", dueDate: "2026-12-18", amount: 3.89 }),
    occ({ id: "sal12", recurringId: "sal", dueDate: "2026-12-28", amount: 2000 }),
    occ({ id: "gh01", recurringId: "gh", period: "2027-01", dueDate: "2027-01-18", amount: 3.89 }), // next month: shown
    occ({ id: "gh02", recurringId: "gh", period: "2027-02", dueDate: "2027-02-18", amount: 3.89 }), // after: not shown
    occ({ id: "cash12", recurringId: "cash", status: "paid", method: "cash", paidAmount: 40, paidOn: "2026-12-17" }),
    occ({ id: "bank12", recurringId: "bank", status: "paid", method: "bank", paidAmount: 25, paidOn: "2026-12-17" }),
    occ({ id: "x", recurringId: "rent", period: "2026-10", dueDate: "2026-10-30", status: "cancelled" }),
  ];
  const expenses = [
    exp("p", "2026-12-10", 100, "Courses"),
    exp("pend", "2026-12-20", 50, "Dépense en attente", { status: "Pending" }),
  ];

  it("lists the open occurrences by date, grouped by month, with the balance after each", () => {
    const f = buildForecast({ today: "2026-12-17", accounts: [main], incomes: [], expenses, recurrings: recs, occurrences })!;
    expect(f.horizon).toBe("2027-01-31");
    // 1000, minus the bank payment marked by hand and not imported yet (25); cash changes nothing.
    expect(f.startBalance).toBe(975);
    // The late rent (November) is shown in the current month.
    expect(f.months.map((m) => [m.month, m.subtotal, m.endBalance, m.items.map((i) => [i.label, i.amount, Boolean(i.late), i.balance])])).toEqual([
      ["2026-12", 1146.11, 2121.11, [
        ["Loyer", -800, true, 175],
        ["GitHub", -3.89, false, 171.11],
        ["Dépense en attente", -50, false, 121.11],
        ["Salaire", 2000, false, 2121.11],
      ]],
      ["2027-01", -3.89, 2117.22, [["GitHub", -3.89, false, 2117.22]]],
    ]);
    expect(f.endBalance).toBe(2117.22);
    // Spent: the paid expense and the bank payment; not the pending one, not cash.
    expect([f.spent, f.toPay, f.toReceive]).toEqual([125, 853.89, 2000]);
    expect(f.negativeOn).toBeNull();
  });

  it("counts a pending expense that stands for an open occurrence once", () => {
    const free = rec({ id: "free", label: "Free Mobile", keywords: ["free mobile"], amount: 19.99 });
    const f = buildForecast({
      today: "2026-12-17", accounts: [main], incomes: [], recurrings: [free],
      expenses: [exp("x", "2026-12-25", 29.99, "À payer - Free Mobile", { status: "Pending" })],
      occurrences: [occ({ recurringId: "free", dueDate: "2026-12-25", amount: 19.99 })],
    })!;
    expect(f.items.map((i) => [i.label, i.amount])).toEqual([["Free Mobile", -19.99]]);
  });

  it("counts pending expenses in the forecast but not in real spending", () => {
    expect(totalExpenses(expenses)).toBe(100);
    expect(thisMonthExpenses([exp("a", new Date().toISOString().slice(0, 10), 10, "x", { status: "Pending" })])).toBe(0);
  });
});

describe("detection", () => {
  it("ignores dates, numbers and references in labels", () => {
    expect(signatureFor("PRLV SEPA FREE MOBILE 123456 ECH 05/12 DECEMBRE")).toBe("free mobile");
    expect(signatureFor("VIR SALAIRE ACME REF 2026-12 NOV")).toBe("salaire acme");
  });

  it("proposes variable monthly amounts, flagged, and skips labels already covered", () => {
    const list = [
      exp("e1", "2026-09-25", 19.99, "PRLV FREE MOBILE 1"),
      exp("e2", "2026-10-25", 19.99, "PRLV FREE MOBILE 2"),
      exp("e3", "2026-11-25", 29.99, "PRLV FREE MOBILE 3"),
      exp("e4", "2026-12-25", 29.99, "PRLV FREE MOBILE 4"),
    ];
    const found = findRecurringCandidates([], list, [], "2026-12-27");
    expect(found.map((c) => [c.signature, c.variableAmount, c.amount])).toEqual([["free mobile", true, 29.99]]);
    const covered = [rec({ signature: "forfait telephone", keywords: ["free mobile"] })];
    expect(findRecurringCandidates([], list, covered, "2026-12-27")).toEqual([]);
    // Numbered signature of a series created by hand covers the base one too.
    expect(findRecurringCandidates([], list, [rec({ signature: "free mobile #2", status: "dismissed" })], "2026-12-27")).toEqual([]);
  });
});

describe("conversion of the old « À payer - » expenses", () => {
  const pending = (id: string, date: string, amount: number, name: string, category = "Subscriptions") =>
    exp(id, date, amount, `À payer - ${name}`, { status: "Pending", category });
  const legacy = [
    pending("1", "2026-12-18", 3.89, "GitHub"),
    pending("2", "2026-12-22", 6.67, "ElevenLabs"),
    pending("3", "2026-12-22", 0.99, "Apple"),
    pending("4", "2026-12-25", 29.99, "Free Mobile"),
    pending("5", "2027-01-01", 800, "Loyer Elsa", "Housing"),
    pending("6", "2027-01-02", 480, "Loyer Immo XU", "Housing"),
    pending("7", "2027-01-04", 22.99, "Apple"),
    pending("8", "2027-01-04", 16.99, "Apple"),
    pending("9", "2027-01-04", 1.99, "Amazon Digital"),
    pending("10", "2027-01-09", 4.8, "IONOS"),
    pending("11", "2027-01-05", 500, "Tontine Yannick", "Family"),
    exp("12", "2026-12-20", 30, "Cadeau", { status: "Pending" }), // not « À payer »: left alone
  ];
  const confirmed = [
    rec({ id: "free", label: "PRLV FREE MOBILE", signature: "free mobile", amount: 19.99, lastDate: "2026-11-25" }),
    rec({ id: "edf", label: "EDF", signature: "edf", amount: 60 }),
  ];

  it("reads the name after the prefix", () => {
    expect(legacyName("À payer - GitHub")).toBe("GitHub");
    expect(legacyName("A PAYER – Loyer Elsa")).toBe("Loyer Elsa");
    expect(legacyName("Courses")).toBeNull();
  });

  it("plans one series per charge, attaches to the confirmed ones, links the tontine", () => {
    const lines = planConversion({
      expenses: legacy, recurrings: confirmed, occurrences: [],
      tontines: [{
        id: "t1", name: "Tontine Yannick", contribution: 500, frequency: "monthly", startDate: "2026-11-05",
        participants: ["Awa", "Moi", "Jean"], myTurn: 2, repeat: false, paidRounds: [], receivedCycles: [],
      }],
    });
    expect(lines.map((l) => [l.name, l.date, l.amount, l.action.kind === "new" ? [l.action.signature, l.action.keywords, l.action.day] : l.action.kind])).toEqual([
      ["GitHub", "2026-12-18", 3.89, ["github", ["github"], 18]],
      ["Apple", "2026-12-22", 0.99, ["apple", ["apple"], 22]],
      ["ElevenLabs", "2026-12-22", 6.67, ["elevenlabs", ["elevenlabs"], 22]],
      ["Free Mobile", "2026-12-25", 29.99, "attach"], // Free went from 19,99 to 29,99: same series
      ["Loyer Elsa", "2027-01-01", 800, ["loyer elsa", ["elsa"], 1]],
      ["Loyer Immo XU", "2027-01-02", 480, ["loyer immo xu", ["immo xu"], 2]],
      ["Amazon Digital", "2027-01-04", 1.99, ["amazon digital", ["amazon digital"], 4]],
      ["Apple", "2027-01-04", 22.99, ["apple #2", ["apple"], 4]],
      ["Apple", "2027-01-04", 16.99, ["apple #3", ["apple"], 4]],
      ["Tontine Yannick", "2027-01-05", 500, "tontine"],
      ["IONOS", "2027-01-09", 4.8, ["ionos", ["ionos"], 9]],
    ]);
  });

  it("leaves the tontine line pending when no tontine has that name", () => {
    const lines = planConversion({ expenses: legacy, recurrings: [], occurrences: [], tontines: [] });
    expect(lines.find((l) => l.name === "Tontine Yannick")?.action).toEqual({ kind: "skip", reason: "noTontine" });
  });

  it("creates nothing twice when the month's occurrence exists", () => {
    const lines = planConversion({
      expenses: legacy, recurrings: confirmed, occurrences: [occ({ recurringId: "free", period: "2026-12" })], tontines: [],
    });
    expect(lines.find((l) => l.name === "Free Mobile")?.existing).toBe(true);
  });
});
