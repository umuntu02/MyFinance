import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

import { prisma } from "@/lib/prisma";
import { getUserData } from "@/lib/data";
import { createExpense, deleteExpense, updateExpense } from "@/app/actions/expenses";
import { createIncome, deleteIncome, updateIncome } from "@/app/actions/incomes";
import { createGoal, deleteGoal, updateGoal } from "@/app/actions/goals";
import { createCategory, deleteCategory } from "@/app/actions/categories";
import { deleteImportProfile, saveImportProfile } from "@/app/actions/import-profiles";
import { updatePrefs } from "@/app/actions/prefs";
import { importTransactions } from "@/app/actions/import";
import { exportUserData, resetUserData, restoreUserData } from "@/app/actions/backup";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { signInAs } from "./helpers/session";

// ─────────────────────────────────────────────────────────────────────────────
// Isolation between users: user B, signed in, must never read nor change user
// A's data, whatever id B sends. Every Server Action is exercised with A's ids
// while B is the session user. Fictitious data only, on the *_test database.
// ─────────────────────────────────────────────────────────────────────────────

let alice: TestUser;
let bob: TestUser;
const ids = { expense: "", income: "", goal: "", category: "", profile: "" };

const mapping = {
  amountMode: "single" as const,
  dateColumn: "Date",
  amountColumn: "Amount",
  expenseSign: "negative" as const,
  debitColumn: null,
  creditColumn: null,
  descriptionColumns: ["Label"],
  categoryColumn: null,
  labelCleanup: "",
  dateFormat: "auto" as const,
  decimalSeparator: "," as const,
  thousandsSeparator: " " as const,
};

beforeAll(async () => {
  alice = await createTestUser("alice");
  bob = await createTestUser("bob");

  signInAs(alice);
  ids.expense = (await createExpense({ date: "2026-01-10", description: "Fictive groceries", category: "Other", amount: 42.5, status: "Paid" })).id;
  ids.income = (await createIncome({ date: "2026-01-01", source: "Fictive salary", category: "Salary", amount: 2000 })).id;
  ids.goal = (await createGoal({ name: "Fictive trip", icon: "plane", saved: 10, target: 100, targetDate: "2027-01-01" })).id;
  ids.category = (await createCategory({ name: "Alice only", icon: "tag", type: "expense" })).id;
  ids.profile = (await saveImportProfile({ name: "Alice bank", config: mapping })).id;
  await updatePrefs({ currency: "EUR", monthlyBudget: 1234 });
});

afterAll(async () => {
  signInAs(null);
  await removeUsers([alice, bob]);
  await prisma.$disconnect();
});

async function aliceSnapshot() {
  return {
    expense: await prisma.expense.findUnique({ where: { id: ids.expense } }),
    income: await prisma.income.findUnique({ where: { id: ids.income } }),
    goal: await prisma.savingsGoal.findUnique({ where: { id: ids.goal } }),
    category: await prisma.category.findUnique({ where: { id: ids.category } }),
    profile: await prisma.importProfile.findUnique({ where: { id: ids.profile } }),
    prefs: await prisma.userPrefs.findUnique({ where: { userId: alice.id } }),
    counts: {
      expenses: await prisma.expense.count({ where: { userId: alice.id } }),
      incomes: await prisma.income.count({ where: { userId: alice.id } }),
    },
  };
}

describe("isolation between users", () => {
  it("does not expose another user's data when loading", async () => {
    signInAs(bob);
    const data = await getUserData();
    const allIds = [
      ...data.expenses.map((e) => e.id),
      ...data.incomes.map((i) => i.id),
      ...data.savingsGoals.map((g) => g.id),
      ...data.expenseCategories.map((c) => c.id),
      ...data.importProfiles.map((p) => p.id),
    ];
    expect(allIds).not.toContain(ids.expense);
    expect(allIds).not.toContain(ids.income);
    expect(allIds).not.toContain(ids.goal);
    expect(allIds).not.toContain(ids.category);
    expect(allIds).not.toContain(ids.profile);
    expect(data.prefs.monthlyBudget).not.toBe(1234);

    const backup = await exportUserData();
    expect(JSON.stringify(backup)).not.toContain("Fictive groceries");
  });

  it("refuses to update another user's rows", async () => {
    const before = await aliceSnapshot();
    signInAs(bob);
    await expect(
      updateExpense(ids.expense, { date: "2026-02-01", description: "hacked", category: "Other", amount: 1, status: "Paid" }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(
      updateIncome(ids.income, { date: "2026-02-01", source: "hacked", category: "Other", amount: 1 }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(
      updateGoal(ids.goal, { name: "hacked", icon: "x", saved: 0, target: 1, targetDate: "2027-01-01" }),
    ).rejects.toThrow("NOT_FOUND");
    expect(await aliceSnapshot()).toEqual(before);
  });

  it("refuses to delete another user's rows", async () => {
    const before = await aliceSnapshot();
    signInAs(bob);
    await deleteExpense(ids.expense);
    await deleteIncome(ids.income);
    await deleteGoal(ids.goal);
    await deleteCategory(ids.category);
    await deleteImportProfile(ids.profile);
    expect(await aliceSnapshot()).toEqual(before);
  });

  it("keeps bulk actions (import, prefs, restore, reset) scoped to the session user", async () => {
    const before = await aliceSnapshot();
    signInAs(bob);
    await importTransactions([
      { date: "2026-03-01", amount: 9.99, type: "expense", description: "Bob coffee", category: "Other" },
    ]);
    await updatePrefs({ monthlyBudget: 1 });
    await restoreUserData({ data: { incomes: [], expenses: [] } });
    await resetUserData();
    expect(await aliceSnapshot()).toEqual(before);
  });

  it("rejects every action without a session", async () => {
    signInAs(null);
    await expect(deleteExpense(ids.expense)).rejects.toThrow("UNAUTHENTICATED");
    await expect(
      createExpense({ date: "2026-01-10", description: "x", category: "Other", amount: 1, status: "Paid" }),
    ).rejects.toThrow("UNAUTHENTICATED");
    await expect(importTransactions([])).rejects.toThrow("UNAUTHENTICATED");
    await expect(exportUserData()).rejects.toThrow("UNAUTHENTICATED");
  });
});
