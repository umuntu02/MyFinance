import { beforeEach, describe, expect, it } from "vitest";

import { useFinanceStore } from "@/store/useFinanceStore";
import type { Expense } from "@/types";

const row = (id: string): Expense => ({
  id,
  date: "2026-01-01",
  description: `Fictive ${id}`,
  category: "Other",
  amount: 1,
  status: "Paid",
});

describe("undoable delete — store helpers", () => {
  beforeEach(() => {
    useFinanceStore.setState({ expenses: ["a", "b", "c", "d"].map(row) });
  });

  it("removes items then puts them back at their exact former positions", () => {
    const { removeItems, reinsertItems } = useFinanceStore.getState();
    const before = useFinanceStore.getState().expenses;
    const entries = [
      { item: before[1], index: 1 },
      { item: before[3], index: 3 },
    ];
    removeItems("expenses", ["b", "d"]);
    expect(useFinanceStore.getState().expenses.map((e) => e.id)).toEqual(["a", "c"]);

    reinsertItems("expenses", entries);
    expect(useFinanceStore.getState().expenses.map((e) => e.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("never duplicates an item that is already back", () => {
    const { reinsertItems } = useFinanceStore.getState();
    reinsertItems("expenses", [{ item: row("a"), index: 0 }]);
    expect(useFinanceStore.getState().expenses.map((e) => e.id)).toEqual(["a", "b", "c", "d"]);
  });
});
