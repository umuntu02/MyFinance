import { describe, expect, it } from "vitest";
import { findTransferCandidates, looksLikeTransfer } from "@/lib/transfers";
import { totalExpenses, totalIncome, thisMonthExpenses } from "@/lib/selectors";
import type { Expense, Income } from "@/types";

const exp = (id: string, date: string, amount: number, description: string): Expense => ({
  id, date, amount, description, category: "Other", status: "Paid",
});
const inc = (id: string, date: string, amount: number, source: string): Income => ({
  id, date, amount, source, category: "Other",
});

describe("internal transfer detection", () => {
  const expenses = [
    exp("e1", "2026-12-01", 500, "VIR VERS LIVRET A FICTIF"),
    exp("e2", "2026-12-03", 850, "LOYER FICTIF"),
    exp("e3", "2026-12-10", 120, "CB FICTIVE SHOP"),
    exp("e4", "2026-12-20", 300, "VIREMENT COMPTE JOINT FICTIF"),
  ];
  const incomes = [
    inc("i1", "2026-12-02", 500, "VIR DEPUIS COMPTE COURANT FICTIF"),
    inc("i2", "2026-12-04", 850, "REMBOURSEMENT FICTIF"),
    inc("i3", "2026-12-10", 120, "REMBOURSEMENT FICTIF"),
    inc("i4", "2026-12-30", 300, "VIREMENT RECU FICTIF"),
  ];

  it("pairs same amounts on close dates when a leg looks like a transfer", () => {
    const pairs = findTransferCandidates(expenses, incomes, []);
    expect(pairs.map((p) => [p.expense.id, p.income.id])).toEqual([
      ["e3", "i3"], // same day, same amount
      ["e1", "i1"], // labelled as a transfer, 1 day apart
    ]);
  });

  it("does not pair unrelated payments that merely share an amount", () => {
    const pairs = findTransferCandidates(expenses, incomes, []);
    expect(pairs.some((p) => p.expense.id === "e2")).toBe(false); // rent vs refund, 1 day apart
    expect(pairs.some((p) => p.expense.id === "e4")).toBe(false); // 10 days apart
  });

  it("never proposes a pair again once decided", () => {
    const pairs = findTransferCandidates(expenses, incomes, [
      { id: "t1", expenseId: "e1", incomeId: "i1", status: "dismissed" },
    ]);
    expect(pairs.map((p) => p.expense.id)).toEqual(["e3"]);
  });

  it("uses each transaction once", () => {
    const pairs = findTransferCandidates(
      [exp("a", "2026-12-01", 50, "VIR LIVRET"), exp("b", "2026-12-01", 50, "VIR LIVRET")],
      [inc("x", "2026-12-01", 50, "VIR")],
      [],
    );
    expect(pairs).toHaveLength(1);
  });

  it("recognises transfer labels", () => {
    expect(looksLikeTransfer("VIR SEPA VERS LIVRET A")).toBe(true);
    expect(looksLikeTransfer("CB VIRGIN MEGASTORE")).toBe(false);
  });
});

describe("confirmed transfers are left out of totals", () => {
  it("excludes both legs, keeps everything else", () => {
    const ym = new Date().toISOString().slice(0, 7);
    const e = [exp("e1", `${ym}-01`, 500, "VIR LIVRET"), exp("e2", `${ym}-02`, 40, "CB SHOP")];
    const i = [inc("i1", `${ym}-01`, 500, "VIR"), inc("i2", `${ym}-03`, 2000, "SALAIRE")];
    e[0].transferId = "t1";
    i[0].transferId = "t1";
    expect(totalExpenses(e)).toBe(40);
    expect(thisMonthExpenses(e)).toBe(40);
    expect(totalIncome(i)).toBe(2000);
  });
});
