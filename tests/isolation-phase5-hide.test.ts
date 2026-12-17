import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

import { prisma } from "@/lib/prisma";
import { addDays, localToday, parisToday } from "@/lib/dates";
import { seedDefaultsForUser } from "@/lib/user-seed";
import { buildForecast } from "@/lib/forecast";
import { horizonOf, nextMonth } from "@/lib/schedule";
import { tontineForecastItems } from "@/lib/tontine";
import { createAccount } from "@/app/actions/accounts";
import { importTransactions } from "@/app/actions/import";
import { createSeries, loadSnapshot } from "@/app/actions/schedule";
import { hideForecast, setHideNextMonth, showForecast } from "@/app/actions/forecast-hide";
import type { FinanceSnapshot } from "@/store/useFinanceStore";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { signInAs } from "./helpers/session";

// Hiding next month on the forecast (phase 5.2), against the database: hiding
// changes no occurrence, a hidden item paid early is still recognised at
// import, the current month cannot be hidden, rows are per user, the account
// setting, and rows of a month that has started are dropped. Fictitious data.

const today = localToday();
const month = today.slice(0, 7);
const next = nextMonth(month);
let eva: TestUser;
let fred: TestUser;

beforeAll(async () => {
  [eva, fred] = await Promise.all(["eva52", "fred52"].map((l) => createTestUser(l)));
  for (const u of [eva, fred]) {
    await seedDefaultsForUser(u.id);
    signInAs(u);
    await createAccount({ name: "Compte fictif", balance: 1000, balanceDate: "2026-01-01" });
  }
});

afterAll(async () => {
  signInAs(null);
  await removeUsers([eva, fred]);
  await prisma.$disconnect();
});

const forecastOf = (s: FinanceSnapshot) =>
  buildForecast({
    today, accounts: s.bankAccounts, incomes: s.incomes, expenses: s.expenses, recurrings: s.recurrings, occurrences: s.occurrences,
    extra: tontineForecastItems(s.tontines, today, addDays(horizonOf(today), 1)),
    hide: {
      now: parisToday(),
      months: [...s.forecastHides.filter((h) => h.key === "").map((h) => h.month), ...(s.prefs.hideNextMonth ? [next] : [])],
      keys: s.forecastHides.filter((h) => h.key !== "").map((h) => h.key),
    },
  })!;

describe("hiding next month", () => {
  it("changes nothing on the item, and a hidden item paid early is still recognised at import", async () => {
    signInAs(eva);
    let s = await createSeries({
      type: "expense", label: "Box fictive", amount: 30, category: "Other", accountId: null, frequency: "monthly",
      dayOfMonth: 3, keywords: ["box fictive"], variableAmount: false, endDate: null, firstDate: today,
    });
    const r = s.recurrings.find((x) => x.label === "Box fictive")!;
    const target = s.occurrences.find((o) => o.recurringId === r.id && o.period === next)!;
    const before = await prisma.occurrence.findMany({ where: { userId: eva.id }, orderBy: { period: "asc" } });

    s = await hideForecast(next, `occ:${target.id}`);
    expect(s.forecastHides).toEqual([{ month: next, key: `occ:${target.id}` }]);
    // Not deleted, not paid, not paused, no later month created.
    expect(await prisma.occurrence.findMany({ where: { userId: eva.id }, orderBy: { period: "asc" } })).toEqual(before);
    expect(s.recurrings.find((x) => x.id === r.id)!.paused).toBe(false);
    const f = forecastOf(s);
    expect([f.hiddenCount, f.hiddenTotal]).toEqual([1, -30]);
    expect(f.months[1].hidden.map((i) => i.occurrenceId)).toEqual([target.id]);

    // Paid four days early: matched at import although hidden.
    const paidOn = addDays(target.dueDate, -4);
    s = await importTransactions([{ date: paidOn, amount: 30, type: "expense", description: "PRLV BOX FICTIVE 123", category: "Other" }]);
    const op = s.expenses.find((e) => e.description === "PRLV BOX FICTIVE 123")!;
    const paid = s.occurrences.find((o) => o.id === target.id)!;
    expect([paid.status, paid.expenseId]).toEqual(["paid", op.id]);
    expect(forecastOf(s).hiddenCount).toBe(0);
  });

  it("hides the whole month, shows it again, and never hides the current month", async () => {
    signInAs(eva);
    let s = await hideForecast(next);
    expect(s.forecastHides.map((h) => [h.month, h.key])).toContainEqual([next, ""]);
    s = await hideForecast(next); // idempotent
    expect(s.forecastHides.filter((h) => h.key === "")).toHaveLength(1);
    s = await showForecast(next);
    expect(s.forecastHides.filter((h) => h.key === "")).toHaveLength(0);

    await expect(hideForecast(parisToday().slice(0, 7))).rejects.toThrow("NOT_HIDEABLE");
    await expect(hideForecast(next, "occ:x; drop")).rejects.toThrow();
    await expect(hideForecast("2027-13")).rejects.toThrow();
  });

  it("keeps the setting on the account, off by default, per user", async () => {
    signInAs(fred);
    let s = await loadSnapshot();
    expect([s.prefs.hideNextMonth, s.forecastHides]).toEqual([false, []]);
    s = await setHideNextMonth(true);
    expect(s.prefs.hideNextMonth).toBe(true);
    expect((await prisma.userPrefs.findUnique({ where: { userId: fred.id } }))!.hideNextMonth).toBe(true);

    signInAs(eva);
    s = await loadSnapshot();
    expect(s.prefs.hideNextMonth).toBe(false);
    expect(s.forecastHides.every((h) => h.month === next)).toBe(true);
  });

  it("drops rows whose month has started (they are shown again without any action)", async () => {
    await prisma.forecastHide.create({ data: { userId: fred.id, month, itemKey: "" } });
    await prisma.forecastHide.create({ data: { userId: fred.id, month: "2026-01", itemKey: "occ:old" } });
    signInAs(fred);
    const s = await loadSnapshot();
    expect(s.forecastHides).toEqual([]);
    expect(await prisma.forecastHide.count({ where: { userId: fred.id } })).toBe(0);
  });
});
