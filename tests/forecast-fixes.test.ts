import { describe, expect, it } from "vitest";

import { labelHasKeyword, shortName } from "@/lib/categorize";
import { buildForecast } from "@/lib/forecast";
import { findRecurringCandidates } from "@/lib/recurring";
import { findMatches, planConversion, plannedOccurrences, displayName } from "@/lib/schedule";
import { tontineForecastItems } from "@/lib/tontine";
import type { BankAccount, Expense, Occurrence, Recurring, Tontine } from "@/types";

// Fixes of the forecast page (phase 5.1). Each block reproduces one problem
// reported on the real page, with fictitious data shaped like it.

const TODAY = "2026-12-17";
const exp = (id: string, date: string, amount: number, description: string, extra: Partial<Expense> = {}): Expense => ({
  id, date, amount, description, category: "Other", status: "Paid", ...extra,
});
const pending = (id: string, date: string, amount: number, name: string) =>
  exp(id, date, amount, `À payer - ${name}`, { status: "Pending", category: "Subscriptions" });
const rec = (over: Partial<Recurring>): Recurring => ({
  id: "r", type: "expense", signature: "x", label: "X", category: "Other", amount: 10, frequency: "monthly",
  lastDate: "2026-11-01", status: "confirmed", keywords: [], variableAmount: false, paused: false, ...over,
});
const occ = (over: Partial<Occurrence>): Occurrence => ({
  id: "o", recurringId: "r", period: "2026-12", dueDate: "2026-12-18", amount: 10, status: "due", rejected: [], ...over,
});
const main: BankAccount = { id: "a1", name: "Compte principal", isMain: true, balance: 1000, balanceDate: "2026-12-16" };
const tx = (id: string, date: string, label: string, amount: number) => ({ id, type: "expense" as const, date, label, amount });

describe("1. false « En retard »: every keyword word present, any order, once", () => {
  // Series detected from the bank labels: the signature skips "com", numbers
  // and connectors, so its words are not side by side in the label.
  const hostinger = rec({ id: "h", label: "hostinger.com Larnak 06/12 - Hostinger", signature: "hostinger larnak hostinger", amount: 25.79, lastDate: "2026-11-07" });
  const crcam = rec({ id: "c", label: "CRCAM D ILLE ET VILAINE", signature: "crcam ille vilaine", amount: 9.54, lastDate: "2026-11-07" });
  const prime = rec({ id: "p", label: "AMAZON PRIME FR PAYL", signature: "amazon prime payl", amount: 6.99, lastDate: "2026-11-14" });

  it("finds the keyword words wherever they are in the label", () => {
    expect(labelHasKeyword("hostinger.com Larnak 06/12 - Hostinger", "hostinger larnak hostinger")).toBe(true);
    expect(labelHasKeyword("CRCAM D ILLE ET VILAINE", "crcam ille vilaine")).toBe(true);
    expect(labelHasKeyword("AMAZON PRIME FR PAYL", "amazon prime payl")).toBe(true);
    expect(labelHasKeyword("PAYL AMAZON PRIME", "amazon prime payl")).toBe(true); // any order
    // Every word is required, and whole words only.
    expect(labelHasKeyword("CRCAM NORMANDIE", "crcam ille vilaine")).toBe(false);
    expect(labelHasKeyword("AMAZON MARKETPLACE", "amazon prime")).toBe(false);
    expect(labelHasKeyword("APPLEBEES", "apple")).toBe(false);
  });

  it("settles the three occurrences with the imported operations", () => {
    const { auto, ask } = findMatches({
      recurrings: [hostinger, crcam, prime],
      occurrences: [
        occ({ id: "oh", recurringId: "h", dueDate: "2026-12-07", amount: 25.79 }),
        occ({ id: "oc", recurringId: "c", dueDate: "2026-12-07", amount: 9.54 }),
        occ({ id: "op", recurringId: "p", dueDate: "2026-12-14", amount: 6.99 }),
      ],
      txs: [
        tx("th", "2026-12-07", "hostinger.com Larnak 06/12 - Hostinger", 25.79),
        tx("tc", "2026-12-07", "CRCAM D ILLE ET VILAINE", 9.54),
        tx("tp", "2026-12-14", "AMAZON PRIME FR PAYL", 6.99),
      ],
    });
    expect(auto.map((l) => [l.occurrenceId, l.txId]).sort()).toEqual([["oc", "tc"], ["oh", "th"], ["op", "tp"]]);
    expect(ask).toEqual([]);
  });

  it("tells several Apple payments apart by amount and date", () => {
    const apple = (id: string, amount: number, day: number) =>
      rec({ id, label: "Apple", signature: id, keywords: ["apple"], amount, dayOfMonth: day });
    const { auto, ask } = findMatches({
      recurrings: [apple("a1", 0.99, 22), apple("a2", 22.99, 4), apple("a3", 16.99, 4)],
      occurrences: [
        occ({ id: "o1", recurringId: "a1", dueDate: "2026-12-22", amount: 0.99 }),
        occ({ id: "o2", recurringId: "a2", dueDate: "2026-12-04", amount: 22.99 }),
        occ({ id: "o3", recurringId: "a3", dueDate: "2026-12-04", amount: 16.99 }),
      ],
      txs: [
        tx("t2", "2026-12-04", "APPLE.COM/BILL", 22.99),
        tx("t3", "2026-12-05", "APPLE.COM/BILL", 16.99),
        tx("t1", "2026-12-21", "APPLE.COM/BILL", 0.99),
      ],
    });
    expect(auto.map((l) => [l.occurrenceId, l.txId]).sort()).toEqual([["o1", "t1"], ["o2", "t2"], ["o3", "t3"]]);
    expect(ask).toEqual([]);
  });

  it("still asks when two payments of the same amount could fit", () => {
    const r = rec({ id: "a", keywords: ["apple"], amount: 0.99 });
    const { auto, ask } = findMatches({
      recurrings: [r],
      occurrences: [occ({ id: "o", recurringId: "a", dueDate: "2026-12-22", amount: 0.99 })],
      txs: [tx("x", "2026-12-21", "APPLE.COM/BILL", 0.99), tx("y", "2026-12-23", "APPLE.COM/BILL", 0.99)],
    });
    expect(auto).toEqual([]);
    expect(ask.map((s) => s.candidates.map((c) => c.txId))).toEqual([["x", "y"]]);
  });
});

describe("2. period: until the end of the NEXT month, subtotal and balance per month", () => {
  const gh = rec({ id: "gh", label: "GitHub", amount: 3.89, dayOfMonth: 18, lastDate: "2026-11-18" });

  it("plans this month and next month", () => {
    expect(plannedOccurrences(gh, TODAY).map((p) => [p.period, p.dueDate])).toEqual([
      ["2026-12", "2026-12-18"], ["2027-01", "2027-01-18"],
    ]);
    const weekly = rec({ frequency: "weekly", lastDate: "2026-12-24" });
    expect(plannedOccurrences(weekly, TODAY).map((p) => p.dueDate)).toEqual([
      "2026-12-24", "2026-12-31", "2027-01-07", "2027-01-14", "2027-01-21", "2027-01-28",
    ]);
  });

  it("shows both months, each with its subtotal and estimated balance", () => {
    const f = buildForecast({
      today: TODAY, accounts: [main], incomes: [], expenses: [], recurrings: [gh],
      occurrences: [
        occ({ id: "d", recurringId: "gh", dueDate: "2026-12-18", amount: 3.89 }),
        occ({ id: "j", recurringId: "gh", period: "2027-01", dueDate: "2027-01-18", amount: 3.89 }),
      ],
    })!;
    expect(f.horizon).toBe("2027-01-31");
    expect(f.months.map((m) => [m.month, m.end, m.subtotal, m.endBalance])).toEqual([
      ["2026-12", "2026-12-31", -3.89, 996.11],
      ["2027-01", "2027-01-31", -3.89, 992.22],
    ]);
    expect(f.endBalance).toBe(992.22);
  });

  it("keeps a month with nothing due, and puts late items in the current month", () => {
    const f = buildForecast({
      today: TODAY, accounts: [main], incomes: [], expenses: [], recurrings: [gh],
      occurrences: [occ({ id: "late", recurringId: "gh", period: "2026-11", dueDate: "2026-11-18", amount: 3.89 })],
    })!;
    expect(f.months.map((m) => [m.month, m.items.map((i) => [i.date, Boolean(i.late)]), m.endBalance])).toEqual([
      ["2026-12", [["2026-11-18", true]], 996.11],
      ["2027-01", [], 996.11],
    ]);
  });

  it("moves on from January to February", () => {
    const rent = rec({ id: "rent", label: "Loyer", amount: 800, dayOfMonth: 31, lastDate: "2026-12-31" });
    expect(plannedOccurrences(rent, "2027-01-31").map((p) => p.dueDate)).toEqual(["2027-01-31", "2027-02-28"]);
    expect(plannedOccurrences(rent, "2027-02-01").map((p) => p.dueDate)).toEqual(["2027-02-28", "2027-03-31"]);
    const f = buildForecast({
      today: "2027-02-01", accounts: [{ ...main, balanceDate: "2027-01-31" }], incomes: [], expenses: [], recurrings: [rent],
      occurrences: [
        occ({ id: "jan", recurringId: "rent", period: "2027-01", dueDate: "2027-01-31", amount: 800 }), // not paid: late
        occ({ id: "feb", recurringId: "rent", period: "2027-02", dueDate: "2027-02-28", amount: 800 }),
        occ({ id: "mar", recurringId: "rent", period: "2027-03", dueDate: "2027-03-31", amount: 800 }),
      ],
    })!;
    expect(f.horizon).toBe("2027-03-31");
    expect(f.months.map((m) => [m.month, m.items.map((i) => [i.date, Boolean(i.late)]), m.endBalance])).toEqual([
      ["2027-02", [["2027-01-31", true], ["2027-02-28", false]], -600],
      ["2027-03", [["2027-03-31", false]], -1400],
    ]);
  });
});

describe("3. tontine: the « À payer » line is round 3 of the tontine « Tontine »", () => {
  const tontine: Tontine = {
    id: "t", name: "Tontine", contribution: 500, frequency: "monthly", startDate: "2026-11-05",
    participants: ["Ally", "Moi", "Yannick", "Tidiane"], myTurn: 2, repeat: false, paidRounds: [1], receivedCycles: [1],
  };
  const line = pending("y", "2027-01-05", 500, "Tontine Yannick");

  it("links the line to round 3 by beneficiary, date and amount", () => {
    const [l] = planConversion({ expenses: [line], recurrings: [], occurrences: [], tontines: [tontine] });
    expect(l.action).toEqual({ kind: "tontine", tontineId: "t", tontineName: "Tontine", round: 3, beneficiary: "Yannick" });
  });

  it("counts the 500 € once in the forecast, before the conversion too", () => {
    const f = buildForecast({
      today: TODAY, accounts: [main], incomes: [], expenses: [line], recurrings: [], occurrences: [],
      extra: tontineForecastItems([tontine], TODAY, "2027-02-01"),
    })!;
    expect(f.items.map((i) => [i.date, i.amount, i.source])).toEqual([["2027-01-05", -500, "tontine"]]);
  });
});

describe("4. keywords of the conversion, from the real past operations", () => {
  const history = [
    exp("h1", "2026-10-04", 1.99, "AMZ DIGITAL FR 04/10"),
    exp("h2", "2026-11-04", 1.99, "AMZ DIGITAL FR 04/11"),
    exp("h3", "2026-11-01", 800, "VIR INST VERS ELSA"),
    exp("h4", "2026-10-01", 800, "VIR VERS DUSHIME ELSA"),
    exp("h5", "2026-11-12", 25, "VIR WERO ELSA"),
    exp("h6", "2026-11-20", 790, "VIR WERO ELSA CAUTION"),
    exp("h7", "2026-11-22", 0.99, "APPLE.COM/BILL ITUNES"),
    exp("h8", "2026-11-04", 22.99, "APPLE.COM/BILL ICLOUD"),
    exp("h9", "2026-11-04", 16.99, "APPLE.COM/BILL MUSIC"),
  ];
  const lines = planConversion({
    expenses: [
      ...history,
      pending("1", "2027-01-01", 800, "Loyer Elsa"),
      pending("2", "2027-01-04", 1.99, "Amazon Digital"),
      pending("3", "2026-12-22", 0.99, "Apple"),
      pending("4", "2027-01-04", 22.99, "Apple"),
      pending("5", "2027-01-04", 16.99, "Apple"),
    ],
    recurrings: [], occurrences: [], tontines: [],
  });
  const keywords = (id: string) => {
    const a = lines.find((l) => l.expenseId === id)!.action;
    return a.kind === "new" ? a.keywords : null;
  };

  it("proposes the words of the bank labels, never a Wero transfer", () => {
    expect(keywords("2")).toEqual(["amz digital"]);
    expect(keywords("1")).toEqual(["inst vers elsa", "vers dushime elsa"]);
  });

  it("tells the Apple charges apart by amount and day", () => {
    expect([keywords("3"), keywords("4"), keywords("5")]).toEqual([["apple bill itunes"], ["apple bill icloud"], ["apple bill music"]]);
  });

  it("falls back to the name when there is no past operation", () => {
    const [l] = planConversion({ expenses: [pending("x", "2027-01-09", 4.8, "IONOS")], recurrings: [], occurrences: [], tontines: [] });
    expect(l.action).toMatchObject({ kind: "new", keywords: ["ionos"] });
  });
});

describe("5. no double: a charge being converted, or converted, is not proposed again", () => {
  const free = [
    exp("f1", "2026-09-25", 19.99, "PRLV SEPA FREE MOBILE 1"),
    exp("f2", "2026-10-25", 19.99, "PRLV SEPA FREE MOBILE 2"),
    exp("f3", "2026-11-25", 19.99, "PRLV SEPA FREE MOBILE 3"),
    exp("i1", "2026-10-02", 480, "VIR SEPA IMMO XU GESTION"),
    exp("i2", "2026-11-02", 480, "VIR SEPA IMMO XU GESTION"),
    exp("i3", "2026-12-02", 480, "VIR SEPA IMMO XU GESTION"),
  ];

  it("leaves out the series that an « À payer » line will become", () => {
    expect(findRecurringCandidates([], free, [], TODAY).map((c) => c.signature).sort()).toEqual(["free mobile", "immo xu gestion"]);
    const withLegacy = [...free, pending("p1", "2026-12-25", 29.99, "Free Mobile"), pending("p2", "2027-01-02", 480, "Loyer Immo XU")];
    expect(findRecurringCandidates([], withLegacy, [], TODAY)).toEqual([]);
  });

  it("leaves them out once converted", () => {
    const converted = [
      rec({ id: "a", signature: "free mobile", keywords: ["free mobile"] }),
      rec({ id: "b", signature: "loyer immo xu", keywords: ["immo xu"] }),
    ];
    expect(findRecurringCandidates([], free, converted, TODAY)).toEqual([]);
  });
});

describe("6. short names instead of the full bank label", () => {
  it("keeps the payee", () => {
    expect(shortName("hostinger.com Larnak 06/12 - Hostinger")).toBe("Hostinger");
    expect(shortName("CRCAM D ILLE ET VILAINE")).toBe("Crcam");
    expect(shortName("AMAZON PRIME FR PAYL")).toBe("Amazon Prime");
    expect(shortName("PRLV SEPA FREE MOBILE 123456")).toBe("Free Mobile");
    expect(shortName("VIR INST VERS ELSA")).toBe("Elsa");
  });

  it("keeps a name the user typed", () => {
    expect(displayName("Hostinger")).toBe("Hostinger");
    expect(displayName("Loyer Elsa")).toBe("Loyer Elsa");
    expect(displayName("Free Mobile")).toBe("Free Mobile");
    expect(displayName("hostinger.com Larnak 06/12 - Hostinger")).toBe("Hostinger");
    expect(displayName("CRCAM D ILLE ET VILAINE")).toBe("Crcam");
  });
});
