import { describe, expect, it } from "vitest";

import { addMonth, daysBetween } from "@/lib/dates";
import { findRecurringCandidates, occurrencesAfter } from "@/lib/recurring";
import { accountBalance, buildForecast } from "@/lib/forecast";
import type { BankAccount, Expense, Income, Recurring } from "@/types";

// Fictitious data only.

const exp = (id: string, date: string, amount: number, description: string, extra: Partial<Expense> = {}): Expense => ({
  id, date, amount, description, category: "Other", status: "Paid", ...extra,
});
const inc = (id: string, date: string, amount: number, source: string, extra: Partial<Income> = {}): Income => ({
  id, date, amount, source, category: "Other", ...extra,
});
const rec = (over: Partial<Recurring>): Recurring => ({
  id: "r", type: "expense", signature: "x", label: "X", category: "Other", amount: 0,
  frequency: "monthly", lastDate: "2026-12-01", status: "confirmed", ...over,
});
const main: BankAccount = { id: "a1", name: "Compte principal", isMain: true, balance: 1000, balanceDate: "2026-12-10" };

describe("dates", () => {
  it("adds a month and clamps to the month length", () => {
    expect(addMonth("2026-01-31")).toBe("2026-02-28");
    expect(addMonth("2026-02-28", 31)).toBe("2026-03-31");
    expect(addMonth("2026-12-15")).toBe("2027-01-15");
    expect(daysBetween("2026-12-01", "2026-12-31")).toBe(30);
  });

  it("keeps the anchor day across short months", () => {
    expect(occurrencesAfter({ frequency: "monthly" }, "2026-01-31", "2026-05-01")).toEqual([
      "2026-02-28", "2026-03-31", "2026-04-30",
    ]);
  });
});

describe("recurring payment detection", () => {
  const expenses = [
    // Rent: monthly, same amount
    exp("l1", "2026-09-03", 850, "PRLV LOYER FICTIF 0923"),
    exp("l2", "2026-10-03", 850, "PRLV LOYER FICTIF 1023"),
    exp("l3", "2026-11-04", 850, "PRLV LOYER FICTIF 1123"),
    exp("l4", "2026-12-03", 850, "PRLV LOYER FICTIF 1223"),
    // Phone: monthly, small variations
    exp("p1", "2026-10-12", 19.99, "PRLV SEPA FREE MOBILE 111"),
    exp("p2", "2026-11-12", 21.5, "PRLV SEPA FREE MOBILE 222"),
    exp("p3", "2026-12-12", 19.99, "PRLV SEPA FREE MOBILE 333"),
    // Supermarket: frequent but irregular amounts and intervals
    exp("s1", "2026-11-02", 54.2, "CB SUPERMARCHE FICTIF"),
    exp("s2", "2026-11-09", 12.1, "CB SUPERMARCHE FICTIF"),
    exp("s3", "2026-11-30", 87, "CB SUPERMARCHE FICTIF"),
    exp("s4", "2026-12-04", 33, "CB SUPERMARCHE FICTIF"),
    // Only twice
    exp("g1", "2026-11-20", 9.99, "PRLV SALLE SPORT FICTIVE"),
    exp("g2", "2026-12-20", 9.99, "PRLV SALLE SPORT FICTIVE"),
    // Stopped long ago
    exp("o1", "2026-03-05", 15, "PRLV ANCIEN ABO"),
    exp("o2", "2026-04-05", 15, "PRLV ANCIEN ABO"),
    exp("o3", "2026-05-05", 15, "PRLV ANCIEN ABO"),
    // Pending: not counted
    exp("x1", "2026-10-15", 40, "ASSURANCE FICTIVE", { status: "Pending" }),
    exp("x2", "2026-11-15", 40, "ASSURANCE FICTIVE", { status: "Pending" }),
    exp("x3", "2026-12-15", 40, "ASSURANCE FICTIVE", { status: "Pending" }),
  ];
  const incomes = [
    inc("w1", "2026-09-28", 2100, "VIR SALAIRE ACME FICTIF SEPT", { category: "Salary" }),
    inc("w2", "2026-10-28", 2100, "VIR SALAIRE ACME FICTIF OCT", { category: "Salary" }),
    inc("w3", "2026-11-27", 2180, "VIR SALAIRE ACME FICTIF NOV", { category: "Salary" }),
  ];

  it("finds monthly rent, phone and salary, nothing else", () => {
    const found = findRecurringCandidates(incomes, expenses, [], "2026-12-17");
    expect(found.map((c) => [c.type, c.signature, c.frequency, c.count])).toEqual([
      ["income", "salaire acme fictif", "monthly", 3],
      ["expense", "loyer fictif", "monthly", 4],
      ["expense", "free mobile", "monthly", 3],
    ]);
    const salary = found[0];
    expect([salary.amount, salary.lastDate, salary.category]).toEqual([2180, "2026-11-27", "Salary"]);
  });

  it("ignores internal transfers and series already decided", () => {
    const withTransfers = incomes.map((i) => ({ ...i, transferId: "t" }));
    const decided = [rec({ signature: "loyer fictif", status: "dismissed" })];
    const found = findRecurringCandidates(withTransfers, expenses, decided, "2026-12-17");
    expect(found.map((c) => c.signature)).toEqual(["free mobile"]);
  });

  it("detects weekly series", () => {
    const weekly = ["2026-11-19", "2026-11-26", "2026-12-03", "2026-12-10"].map((d, i) => exp(`k${i}`, d, 25, "CB CRECHE FICTIVE"));
    const found = findRecurringCandidates([], weekly, [], "2026-12-17");
    expect(found.map((c) => [c.signature, c.frequency])).toEqual([["creche fictive", "weekly"]]);
  });
});

describe("account balance", () => {
  it("adds transactions after the balance date, main account takes unassigned ones", () => {
    const second: BankAccount = { id: "a2", name: "Livret", isMain: false, balance: 500, balanceDate: "2026-12-01" };
    const incomes = [inc("i1", "2026-12-12", 200, "A"), inc("i2", "2026-12-05", 999, "before"), inc("i3", "2026-12-12", 100, "B", { accountId: "a2" })];
    const expenses = [
      exp("e1", "2026-12-11", 50.1, "C"),
      exp("e2", "2026-12-11", 30, "pending", { status: "Pending" }),
      exp("e3", "2026-12-11", 20, "D", { accountId: "a2" }),
    ];
    expect(accountBalance(main, incomes, expenses)).toBe(1149.9);
    expect(accountBalance(second, incomes, expenses)).toBe(580);
  });
});

describe("forecast", () => {
  const today = "2026-12-17";
  const salary = rec({ id: "s", type: "income", signature: "salaire acme", label: "SALAIRE ACME", category: "Salary", amount: 2100, lastDate: "2026-11-27" });
  const rent = rec({ id: "l", signature: "loyer", label: "LOYER", amount: 850, lastDate: "2026-12-03" });
  const phone = rec({ id: "p", signature: "free mobile", label: "FREE MOBILE", amount: 20, lastDate: "2026-11-20" });

  it("runs to the next salary with upcoming payments, per-day amount and no alert", () => {
    const f = buildForecast({ today, accounts: [main], incomes: [], expenses: [], recurrings: [salary, rent, phone] })!;
    expect([f.horizon, f.horizonKind, f.days]).toEqual(["2026-12-27", "salary", 10]);
    expect(f.items.map((i) => [i.date, i.amount])).toEqual([["2026-12-20", -20]]); // rent next on 3 Jan, after salary
    expect([f.startBalance, f.endBalance, f.perDay, f.negativeOn]).toEqual([1000, 980, 98, null]);
  });

  it("warns on the first day the balance goes below zero", () => {
    const low = { ...main, balance: 15 };
    const f = buildForecast({ today, accounts: [low], incomes: [], expenses: [], recurrings: [salary, phone] })!;
    expect([f.endBalance, f.minBalance, f.negativeOn, f.perDay]).toEqual([-5, -5, "2026-12-20", 0]);
  });

  it("falls back to the end of the month and counts pending expenses and extra items once", () => {
    const expenses = [exp("pe", "2026-12-19", 20, "PRLV FREE MOBILE", { status: "Pending" })];
    const f = buildForecast({
      today, accounts: [main], incomes: [], expenses, recurrings: [phone],
      extra: [{ date: "2026-12-24", label: "Tontine", amount: -100, source: "tontine" }],
    })!;
    expect([f.horizon, f.horizonKind]).toEqual(["2026-12-31", "monthEnd"]);
    expect(f.items.map((i) => [i.source, i.amount])).toEqual([["pending", -20], ["tontine", -100]]);
    expect(f.endBalance).toBe(880);
  });

  it("counts a payment expected before today but not seen yet, flagged late", () => {
    const f = buildForecast({ today, accounts: [main], incomes: [], expenses: [], recurrings: [rec({ ...rent, lastDate: "2026-11-03" })] })!;
    expect(f.items.map((i) => [i.date, i.amount, i.late])).toEqual([[today, -850, true]]);
  });

  it("needs at least one account with a balance", () => {
    expect(buildForecast({ today, accounts: [], incomes: [], expenses: [], recurrings: [] })).toBeNull();
  });
});
