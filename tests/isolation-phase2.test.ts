import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

import { prisma } from "@/lib/prisma";
import { getUserData } from "@/lib/data";
import { seedDefaultsForUser } from "@/lib/user-seed";
import { createExpense } from "@/app/actions/expenses";
import { createIncome } from "@/app/actions/incomes";
import { deleteRules, learnFromCorrections, saveRule, updateRule } from "@/app/actions/rules";
import { confirmTransfer, dismissTransfer, removeTransfer } from "@/app/actions/transfers";
import { bulkDelete, bulkSetCategory } from "@/app/actions/bulk";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { signInAs } from "./helpers/session";

// Phase 2 actions (rules, transfers, bulk edits): user B must never read nor
// change user A's data. Fictitious data only, on the *_test database.

let alice: TestUser;
let bob: TestUser;
const ids = { expense: "", expense2: "", income: "", rule: "", transfer: "", bobExpense: "", bobIncome: "" };

async function snapshot() {
  signInAs(alice);
  const s = await getUserData();
  return JSON.stringify([s.expenses, s.incomes, s.categoryRules, s.transfers]);
}

beforeAll(async () => {
  alice = await createTestUser("alice2");
  bob = await createTestUser("bob2");
  await seedDefaultsForUser(alice.id);
  await seedDefaultsForUser(bob.id);

  signInAs(alice);
  ids.expense = (await createExpense({ date: "2026-12-01", description: "VIR LIVRET FICTIF", category: "Other", amount: 500, status: "Paid" })).id;
  ids.expense2 = (await createExpense({ date: "2026-12-02", description: "CB FICTIVE SHOP", category: "Other", amount: 20, status: "Paid" })).id;
  ids.income = (await createIncome({ date: "2026-12-02", source: "VIR FICTIF", category: "Other", amount: 500 })).id;
  ids.rule = (await saveRule({ type: "expense", keyword: "Fictive Shop", category: "Shopping" })).id;
  ids.transfer = (await confirmTransfer({ expenseId: ids.expense, incomeId: ids.income })).id;

  signInAs(bob);
  ids.bobExpense = (await createExpense({ date: "2026-12-01", description: "VIR FICTIF", category: "Other", amount: 500, status: "Paid" })).id;
  ids.bobIncome = (await createIncome({ date: "2026-12-01", source: "VIR FICTIF", category: "Other", amount: 500 })).id;
});

afterAll(async () => {
  signInAs(null);
  await removeUsers([alice, bob]);
  await prisma.$disconnect();
});

describe("phase 2 isolation between users", () => {
  it("Alice's confirmed transfer leaves both legs out of her totals", async () => {
    signInAs(alice);
    const s = await getUserData();
    expect(s.expenses.find((e) => e.id === ids.expense)?.transferId).toBe(ids.transfer);
    expect(s.incomes.find((i) => i.id === ids.income)?.transferId).toBe(ids.transfer);
    expect(s.categoryRules.map((r) => r.keyword)).toEqual(["fictive shop"]);
  });

  it("Bob can neither see nor change Alice's rules, transfers or transactions", async () => {
    const before = await snapshot();

    signInAs(bob);
    const bobView = await getUserData();
    expect(bobView.categoryRules).toEqual([]);
    expect(bobView.transfers).toEqual([]);

    await expect(updateRule(ids.rule, { type: "expense", keyword: "x", category: "Other" })).rejects.toThrow("NOT_FOUND");
    await deleteRules([ids.rule]);
    await expect(confirmTransfer({ expenseId: ids.expense, incomeId: ids.income })).rejects.toThrow("NOT_FOUND");
    await expect(dismissTransfer({ expenseId: ids.bobExpense, incomeId: ids.income })).rejects.toThrow("NOT_FOUND");
    await removeTransfer(ids.transfer);
    expect(await bulkSetCategory("expense", [ids.expense, ids.expense2], "Other")).toEqual({ count: 0 });
    expect(await bulkDelete("expense", [ids.expense, ids.expense2])).toEqual({ count: 0 });
    expect(await bulkDelete("income", [ids.income])).toEqual({ count: 0 });

    expect(await snapshot()).toBe(before);
  });

  it("rejects rules and bulk edits pointing to a category the user does not have", async () => {
    signInAs(bob);
    await expect(saveRule({ type: "expense", keyword: "abc", category: "Alice only" })).rejects.toThrow("UNKNOWN_CATEGORY");
    await expect(bulkSetCategory("expense", [ids.bobExpense], "Nope")).rejects.toThrow("UNKNOWN_CATEGORY");
    expect(await learnFromCorrections([{ label: "CB FICTIVE", type: "expense", category: "Nope" }])).toEqual([]);
  });

  it("works for the owner: learn, bulk edit, transfer decisions", async () => {
    signInAs(bob);
    const learnt = await learnFromCorrections([{ label: "CB CRECHE FICTIVE 12/03", type: "expense", category: "Family" }]);
    expect(learnt.map((r) => [r.keyword, r.category])).toEqual([["creche", "Family"]]);
    expect(await bulkSetCategory("expense", [ids.bobExpense], "Savings")).toEqual({ count: 1 });
    const t = await dismissTransfer({ expenseId: ids.bobExpense, incomeId: ids.bobIncome });
    expect(t.status).toBe("dismissed");
    const again = await confirmTransfer({ expenseId: ids.bobExpense, incomeId: ids.bobIncome });
    expect([again.id, again.status]).toEqual([t.id, "confirmed"]);
    await removeTransfer(t.id);
    expect((await getUserData()).transfers).toEqual([]);
  });

  it("unauthenticated calls are refused", async () => {
    signInAs(null);
    await expect(saveRule({ type: "expense", keyword: "a", category: "Other" })).rejects.toThrow("UNAUTHENTICATED");
    await expect(bulkDelete("expense", ["x"])).rejects.toThrow("UNAUTHENTICATED");
    await expect(confirmTransfer({ expenseId: "a", incomeId: "b" })).rejects.toThrow("UNAUTHENTICATED");
  });
});
