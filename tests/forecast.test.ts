import { describe, expect, it } from "vitest";

import { addMonth, daysBetween } from "@/lib/dates";
import { findRecurringCandidates } from "@/lib/recurring";
import { accountBalance } from "@/lib/forecast";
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
  frequency: "monthly", lastDate: "2026-12-01", status: "confirmed", keywords: [], variableAmount: false, paused: false, ...over,
});
const main: BankAccount = { id: "a1", name: "Compte principal", isMain: true, balance: 1000, balanceDate: "2026-12-10" };

describe("dates", () => {
  it("adds a month and clamps to the month length", () => {
    expect(addMonth("2026-01-31")).toBe("2026-02-28");
    expect(addMonth("2026-02-28", 31)).toBe("2026-03-31");
    expect(addMonth("2026-12-15")).toBe("2027-01-15");
    expect(daysBetween("2026-12-01", "2026-12-31")).toBe(30);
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
