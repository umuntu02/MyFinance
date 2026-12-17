import { describe, expect, it } from "vitest";

import { schedule, summary, tontineForecastItems } from "@/lib/tontine";
import { buildForecast } from "@/lib/forecast";
import { settlement } from "@/lib/couple";
import type { BankAccount, Tontine } from "@/types";

// Fictitious data only.

const tontine: Tontine = {
  id: "t1",
  name: "Tontine fictive",
  contribution: 100,
  frequency: "monthly",
  startDate: "2026-10-31",
  participants: ["Awa", "Moi", "Jean", "Lina"],
  myTurn: 2,
  paidRounds: [1, 2],
  received: true,
};

describe("rotating tontine", () => {
  it("schedules one round per period, in turn order", () => {
    expect(schedule(tontine).map((r) => [r.round, r.date, r.recipient, r.isMine, r.paid])).toEqual([
      [1, "2026-10-31", "Awa", false, true],
      [2, "2026-11-30", "Moi", true, true],
      [3, "2026-12-31", "Jean", false, false],
      [4, "2027-01-31", "Lina", false, false],
    ]);
  });

  it("computes paid, left to pay and the pot", () => {
    expect(summary(tontine)).toMatchObject({ rounds: 4, pot: 400, paid: 200, leftToPay: 200, toReceive: 0, myDate: "2026-11-30" });
    expect(summary({ ...tontine, received: false, paidRounds: [] }).toReceive).toBe(400);
  });

  it("feeds unpaid contributions and the pot still to come into the forecast", () => {
    const weekly: Tontine = { ...tontine, id: "t2", frequency: "weekly", startDate: "2026-12-10", myTurn: 3, paidRounds: [], received: false };
    const items = tontineForecastItems([tontine, weekly], "2026-12-17", "2027-01-15");
    expect(items.map((i) => [i.date, i.amount, Boolean(i.late)])).toEqual([
      ["2026-12-31", -100, false], // round 3 of the monthly one
      ["2026-12-10", -100, true], // weekly round 1, not paid yet
      ["2026-12-17", -100, false],
      ["2026-12-24", -100, false],
      ["2026-12-31", -100, false],
      ["2026-12-24", 400, false], // my pot, round 3
    ]);

    const main: BankAccount = { id: "a", name: "Compte", isMain: true, balance: 1000, balanceDate: "2026-12-17" };
    const f = buildForecast({ today: "2026-12-17", accounts: [main], incomes: [], expenses: [], recurrings: [], extra: items })!;
    // Until 31 Dec (exclusive): late round counted today, 17 and 24 Dec, the pot on 24 Dec.
    expect(f.items.map((i) => [i.date, i.amount])).toEqual([
      ["2026-12-17", -100], ["2026-12-17", -100], ["2026-12-24", -100], ["2026-12-24", 400],
    ]);
    expect(f.endBalance).toBe(1100);
  });
});

describe("couple settlement", () => {
  it("each partner owes the other the rest of their share", () => {
    // I paid 100 (my share 50 %) and 60 (my share 100 %): partner owes 50.
    // Partner paid 40 (their share 25 %): I owe 30.
    expect(settlement([{ amount: 100, sharedPercent: 50 }, { amount: 60, sharedPercent: 100 }], [{ amount: 40, sharedPercent: 25 }])).toBe(20);
    expect(settlement([], [{ amount: 33.33, sharedPercent: 50 }])).toBe(-16.67);
  });
});
