import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  currentCycle, cycleRounds, cycleSummary, potAmount, roundDate, summary, tontineForecastItems,
} from "@/lib/tontine";
import { buildForecast } from "@/lib/forecast";
import { serializeTontine } from "@/lib/serialize";
import { settlement } from "@/lib/couple";
import type { BankAccount, Tontine } from "@/types";

// Fictitious data only. At each round the beneficiary receives the
// contributions of all the OTHER participants: nobody pays themselves.

const example: Tontine = {
  id: "t1",
  name: "Tontine fictive",
  contribution: 500,
  frequency: "monthly",
  startDate: "2026-11-05",
  participants: ["Tidiane", "Moi", "Yannick", "Ally"],
  myTurn: 2,
  repeat: false,
  paidRounds: [],
  receivedCycles: [],
};

const rows = (t: Tontine, cycle: number, today: string) =>
  cycleRounds(t, cycle, today).map((r) => [r.round, r.date, r.recipient, r.isMine, r.paid, r.late]);

describe("tontine amounts (4 participants, 500 € a month, my turn = 2)", () => {
  it("the pot and my contributions per cycle are 3 × 500 €, not 4 × 500 €", () => {
    expect(potAmount(example)).toBe(1500);
    expect(summary(example, "2026-11-01")).toMatchObject({ pot: 1500, totalToPay: 1500, paid: 0, leftToPay: 1500, myDate: "2026-12-05" });
  });

  it("after paying November: 500 € paid, 1 000 € left to pay", () => {
    const t = { ...example, paidRounds: [1] };
    expect(summary(t, "2026-12-17")).toMatchObject({ pot: 1500, paid: 500, leftToPay: 1000, late: 0, toReceive: 1500 });
  });

  it("my own round is never a contribution: not paid, not left to pay, never late", () => {
    expect(rows(example, 1, "2026-12-17")).toEqual([
      [1, "2026-11-05", "Tidiane", false, false, true],
      [2, "2026-12-05", "Moi", true, false, false], // past and unticked, but not late: I receive
      [3, "2027-01-05", "Yannick", false, false, false],
      [4, "2027-02-05", "Ally", false, false, false],
    ]);
  });

  it("ignores my own round if older data ticked it as paid (kept, not counted)", () => {
    const t = { ...example, paidRounds: [1, 2] };
    expect(t.paidRounds).toEqual([1, 2]);
    expect(summary(t, "2026-12-17")).toMatchObject({ paid: 500, leftToPay: 1000 });
    expect(cycleRounds(t, 1, "2026-12-17")[1]).toMatchObject({ isMine: true, paid: false });
  });

  it("my turn first: I pay the 3 next rounds", () => {
    const t = { ...example, myTurn: 1 };
    expect(rows(t, 1, "2026-12-17").map((r) => [r[3], r[5]])).toEqual([[true, false], [false, true], [false, false], [false, false]]);
    expect(summary(t, "2026-12-17")).toMatchObject({ pot: 1500, paid: 0, leftToPay: 1500, late: 500, myDate: "2026-11-05" });
    const items = tontineForecastItems([t], "2026-11-01", "2027-03-01");
    expect(items.map((i) => [i.date, i.amount])).toEqual([
      ["2026-11-05", 1500], ["2026-12-05", -500], ["2027-01-05", -500], ["2027-02-05", -500],
    ]);
  });

  it("my turn last: I pay the 3 first rounds, then receive 1 500 €", () => {
    const t = { ...example, myTurn: 4 };
    expect(summary(t, "2026-11-01")).toMatchObject({ pot: 1500, leftToPay: 1500, myDate: "2027-02-05" });
    const items = tontineForecastItems([t], "2026-11-01", "2027-03-01");
    expect(items.map((i) => [i.date, i.amount])).toEqual([
      ["2026-11-05", -500], ["2026-12-05", -500], ["2027-01-05", -500], ["2027-02-05", 1500],
    ]);
    expect(items.reduce((sum, i) => sum + i.amount, 0)).toBe(0);
  });

  it("2 participants: I pay once and receive one contribution", () => {
    const t: Tontine = { ...example, participants: ["Moi", "Awa"], myTurn: 1, contribution: 100 };
    expect(potAmount(t)).toBe(100);
    expect(summary(t, "2026-11-01")).toMatchObject({ pot: 100, totalToPay: 100, leftToPay: 100 });
    expect(rows(t, 1, "2026-11-01").map((r) => [r[1], r[3]])).toEqual([["2026-11-05", true], ["2026-12-05", false]]);
    expect(summary({ ...t, paidRounds: [2] }, "2026-12-10")).toMatchObject({ paid: 100, leftToPay: 0 });
  });

  it("weekly tontine: one round a week, pot = 2 × 20 €", () => {
    const t: Tontine = { ...example, frequency: "weekly", startDate: "2026-12-03", contribution: 20, participants: ["Awa", "Moi", "Jean"] };
    expect(potAmount(t)).toBe(40);
    expect(rows(t, 1, "2026-12-11").map((r) => [r[1], r[3], r[5]])).toEqual([
      ["2026-12-03", false, true], ["2026-12-10", true, false], ["2026-12-17", false, false],
    ]);
    expect(summary(t, "2026-12-11")).toMatchObject({ pot: 40, paid: 0, leftToPay: 40, late: 20, myDate: "2026-12-10" });
  });

  it("keeps amounts exact in cents", () => {
    expect(potAmount({ contribution: 33.33, participants: ["a", "b", "c", "d"] })).toBe(99.99);
    expect(summary({ ...example, contribution: 0.1, paidRounds: [1] }, "2026-12-17")).toMatchObject({ pot: 0.3, paid: 0.1, leftToPay: 0.2 });
  });
});

describe("tontine cycles", () => {
  const repeating = { ...example, repeat: true, paidRounds: [1, 3, 4], receivedCycles: [1] };

  it("starts over in the same order on the next date: Tidiane on 5 Mar 2027, me on 5 Apr 2027", () => {
    expect(rows(repeating, 2, "2027-03-01").map((r) => [r[0], r[1], r[2], r[3]])).toEqual([
      [5, "2027-03-05", "Tidiane", false],
      [6, "2027-04-05", "Moi", true],
      [7, "2027-05-05", "Yannick", false],
      [8, "2027-06-05", "Ally", false],
    ]);
    expect(cycleSummary(repeating, 2, "2027-03-01")).toMatchObject({
      cycle: 2, pot: 1500, paid: 0, leftToPay: 1500, received: false, myRound: 6, myDate: "2027-04-05", from: "2027-03-05", to: "2027-06-05",
    });
  });

  it("the cycle in progress changes on the first round of the next cycle", () => {
    expect(currentCycle(repeating, "2026-10-01")).toBe(1);
    expect(currentCycle(repeating, "2027-03-04")).toBe(1);
    expect(currentCycle(repeating, "2027-03-05")).toBe(2);
    expect(currentCycle(repeating, "2027-07-05")).toBe(3);
    // A one-off tontine stays on its only cycle.
    expect(currentCycle({ ...repeating, repeat: false }, "2028-01-01")).toBe(1);
  });

  it("keeps past cycles: payments and received pot of cycle 1 stay attached to it", () => {
    expect(cycleSummary(repeating, 1, "2027-03-10")).toMatchObject({ paid: 1500, leftToPay: 0, received: true, toReceive: 0 });
    expect(summary(repeating, "2027-03-10")).toMatchObject({ cycle: 2, paid: 0, leftToPay: 1500, late: 500, toReceive: 1500 });
  });

  it("the forecast includes the cycles to come, only when the tontine repeats", () => {
    const items = tontineForecastItems([repeating], "2027-02-20", "2027-06-01");
    expect(items.map((i) => [i.date, i.amount])).toEqual([
      ["2027-03-05", -500], ["2027-04-05", 1500], ["2027-05-05", -500],
    ]);
    expect(tontineForecastItems([{ ...repeating, repeat: false }], "2027-02-20", "2027-06-01")).toEqual([]);
  });

  it("a first round on the 31st stays on the 31st, or the last day of shorter months", () => {
    const t: Tontine = { ...example, startDate: "2026-10-31", participants: ["Awa", "Moi", "Jean"], repeat: true };
    expect([1, 2, 3, 4, 5, 6, 7].map((r) => roundDate(t, r))).toEqual([
      "2026-10-31", "2026-11-30", "2026-12-31", "2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30",
    ]);
    expect(cycleSummary(t, 2, "2027-01-31")).toMatchObject({ from: "2027-01-31", to: "2027-03-31", myDate: "2027-02-28" });
    expect(currentCycle(t, "2027-01-30")).toBe(1);
    expect(currentCycle(t, "2027-01-31")).toBe(2);
    expect(roundDate({ startDate: "2027-12-31", frequency: "monthly" }, 3)).toBe("2028-02-29"); // leap year
  });

  it("a weekly tontine starts its next cycle one week after the last round", () => {
    const t: Tontine = { ...example, frequency: "weekly", startDate: "2026-12-03", participants: ["Awa", "Moi", "Jean"], repeat: true };
    expect(cycleSummary(t, 2, "2026-12-01")).toMatchObject({ from: "2026-12-24", myDate: "2026-12-31", to: "2027-01-07" });
    expect(currentCycle(t, "2026-12-24")).toBe(2);
  });

  it("feeds the forecast: late rounds counted, my own round never paid out", () => {
    const main: BankAccount = { id: "a", name: "Compte", isMain: true, balance: 1000, balanceDate: "2026-12-17" };
    const t = { ...example, paidRounds: [] };
    const items = tontineForecastItems([t], "2026-12-17", "2027-02-01");
    expect(items.map((i) => [i.date, i.amount, Boolean(i.late)])).toEqual([
      ["2026-11-05", -500, true], // November not paid yet
      ["2027-01-05", -500, false],
      // 5 Dec is my round, already past and not ticked: no payment, no pot (prudent).
    ]);
    const f = buildForecast({ today: "2026-12-17", accounts: [main], incomes: [], expenses: [], recurrings: [], occurrences: [], extra: items })!;
    // Until 31 Jan: the late round stays at its date, flagged, in December; January's round next.
    expect(f.months.map((m) => [m.month, m.items.map((i) => [i.date, i.amount, Boolean(i.late), i.tontineId, i.round])])).toEqual([
      ["2026-12", [["2026-11-05", -500, true, "t1", 1]]],
      ["2027-01", [["2027-01-05", -500, false, "t1", 3]]],
    ]);
    expect([f.months[0].endBalance, f.endBalance, f.toPay]).toEqual([500, 0, 500]);
  });
});

describe("existing tontines (data from before cycles)", () => {
  const row = {
    id: "t", name: "x", contribution: 500, frequency: "monthly" as const, startDate: new Date("2026-11-05T00:00:00Z"),
    participants: ["Tidiane", "Moi", "Yannick", "Ally"], myTurn: 2, paidRounds: [2, 1], received: true,
    repeat: false, receivedCycles: [],
  };

  it("keeps ticked payments and the received status (as cycle 1)", () => {
    const t = serializeTontine(row);
    expect(t).toMatchObject({ repeat: false, paidRounds: [1, 2], receivedCycles: [1] });
    expect(summary(t, "2026-12-17")).toMatchObject({ paid: 500, leftToPay: 1000, received: true, toReceive: 0 });
    expect(serializeTontine({ ...row, received: false }).receivedCycles).toEqual([]);
    expect(serializeTontine({ ...row, receivedCycles: [1, 3] }).receivedCycles).toEqual([1, 3]);
  });
});

describe("tontine labels", () => {
  const dir = path.resolve(import.meta.dirname, "../messages");
  const langs = readdirSync(dir).filter((f) => f.endsWith(".json"));
  const keysOf = (f: string) => Object.keys(JSON.parse(readFileSync(path.join(dir, f), "utf8")).tontines).sort();

  it("every language has the same tontine labels", () => {
    expect(langs.length).toBeGreaterThan(1);
    for (const f of langs) expect([f, keysOf(f)]).toEqual([f, keysOf("fr.json")]);
  });

  it("French labels follow the receive / pay wording", () => {
    const fr = JSON.parse(readFileSync(path.join(dir, "fr.json"), "utf8")).tontines;
    expect(fr).toMatchObject({
      myTurnLabel: "Mon tour : je reçois {amount}",
      iPay: "Je verse {amount} à {name}",
      myPot: "Je reçois (le {date})",
      received: "Reçu",
      dialogDesc: "À chaque tour, un participant reçoit les cotisations de tous les autres. Il ne cotise pas à son propre tour.",
      potPreview: "Chaque bénéficiaire reçoit {total} ({count} × {amount})",
      repeat: "Recommencer automatiquement après le dernier tour",
    });
    expect(fr.potReceived).toBeUndefined();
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
