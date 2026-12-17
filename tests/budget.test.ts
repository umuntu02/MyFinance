import { describe, expect, it } from "vitest";

import { budgetStatus, budgetUsage } from "@/lib/budget";

describe("budget thresholds", () => {
  it("is green below 80 %", () => {
    expect(budgetStatus(0)).toBe("ok");
    expect(budgetStatus(79.99)).toBe("ok");
  });

  it("turns orange from 80 % (98.4 % is no longer green)", () => {
    expect(budgetStatus(80)).toBe("warning");
    expect(budgetStatus(98.4)).toBe("warning");
    expect(budgetStatus(99.99)).toBe("warning");
  });

  it("turns red from 100 %", () => {
    expect(budgetStatus(100)).toBe("over");
    expect(budgetStatus(150)).toBe("over");
  });

  it("computes the percentage from amounts and handles a missing budget", () => {
    expect(budgetUsage(3444, 3500)).toEqual({ percent: (3444 / 3500) * 100, status: "warning" });
    expect(budgetUsage(100, 0)).toEqual({ percent: 0, status: "none" });
  });
});
