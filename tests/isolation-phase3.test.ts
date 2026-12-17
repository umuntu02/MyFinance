import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

import { prisma } from "@/lib/prisma";
import { getUserData } from "@/lib/data";
import { seedDefaultsForUser } from "@/lib/user-seed";
import { createExpense, updateExpense } from "@/app/actions/expenses";
import { createIncome } from "@/app/actions/incomes";
import { importTransactions } from "@/app/actions/import";
import { bulkSetAccount, createAccount, deleteAccount, updateAccount } from "@/app/actions/accounts";
import { decideRecurring, removeRecurring, updateRecurringAmount } from "@/app/actions/recurring";
import { setCategoryBudget } from "@/app/actions/categories";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { signInAs } from "./helpers/session";

// Phase 3 actions (accounts, recurring payments, category budgets): user B
// must never read nor change user A's data, nor attach a transaction to an
// account of A. Fictitious data only, on the *_test database.

let alice: TestUser;
let bob: TestUser;
const ids = { main: "", livret: "", expense: "", income: "", recurring: "", category: "", bobExpense: "", bobMain: "" };
const series = {
  type: "expense" as const, signature: "loyer fictif", label: "PRLV LOYER FICTIF", category: "Housing",
  amount: 850, frequency: "monthly" as const, lastDate: "2026-12-03",
};

async function snapshot() {
  signInAs(alice);
  const s = await getUserData();
  return JSON.stringify([s.expenses, s.incomes, s.bankAccounts, s.recurrings, s.expenseCategories]);
}

beforeAll(async () => {
  alice = await createTestUser("alice3");
  bob = await createTestUser("bob3");
  await seedDefaultsForUser(alice.id);
  await seedDefaultsForUser(bob.id);

  signInAs(alice);
  ids.main = (await createAccount({ name: "Compte fictif", balance: 1000, balanceDate: "2026-12-01" })).id;
  ids.livret = (await createAccount({ name: "Livret fictif", balance: 500, balanceDate: "2026-12-01" })).id;
  ids.expense = (await createExpense({ date: "2026-12-05", description: "CB FICTIVE", category: "Other", amount: 20, status: "Paid", accountId: ids.livret })).id;
  ids.income = (await createIncome({ date: "2026-12-05", source: "VIR FICTIF", category: "Other", amount: 100 })).id;
  ids.recurring = (await decideRecurring(series, "confirmed")).id;
  ids.category = (await getUserData()).expenseCategories.find((c) => c.name === "Housing")!.id;
  await setCategoryBudget(ids.category, 900);

  signInAs(bob);
  ids.bobMain = (await createAccount({ name: "Compte fictif", balance: 10, balanceDate: "2026-12-01" })).id;
  ids.bobExpense = (await createExpense({ date: "2026-12-05", description: "CB FICTIVE", category: "Other", amount: 5, status: "Paid" })).id;
});

afterAll(async () => {
  signInAs(null);
  await removeUsers([alice, bob]);
  await prisma.$disconnect();
});

describe("phase 3 isolation between users", () => {
  it("the first account is the main one; the main account is stored as no account", async () => {
    signInAs(alice);
    const s = await getUserData();
    expect(s.bankAccounts.map((a) => [a.name, a.isMain])).toEqual([["Compte fictif", true], ["Livret fictif", false]]);
    expect(s.expenses.find((e) => e.id === ids.expense)?.accountId).toBe(ids.livret);
    const moved = await updateExpense(ids.expense, { date: "2026-12-05", description: "CB FICTIVE", category: "Other", amount: 20, status: "Paid", accountId: ids.main });
    expect(moved.accountId).toBeUndefined();
    // Absent accountId leaves it unchanged.
    await updateExpense(ids.expense, { date: "2026-12-05", description: "CB FICTIVE", category: "Other", amount: 20, status: "Paid", accountId: ids.livret });
    const kept = await updateExpense(ids.expense, { date: "2026-12-05", description: "CB FICTIVE", category: "Other", amount: 20, status: "Paid" });
    expect(kept.accountId).toBe(ids.livret);
    expect(s.expenseCategories.find((c) => c.id === ids.category)?.monthlyBudget).toBe(900);
  });

  it("Bob can neither see nor change Alice's accounts, series or budgets", async () => {
    const before = await snapshot();

    signInAs(bob);
    const bobView = await getUserData();
    expect(bobView.bankAccounts.map((a) => a.id)).toEqual([ids.bobMain]);
    expect(bobView.recurrings).toEqual([]);

    await expect(updateAccount(ids.livret, { name: "x", balance: 0, balanceDate: "2026-12-01" })).rejects.toThrow("NOT_FOUND");
    await deleteAccount(ids.livret);
    await deleteAccount(ids.main);
    expect(await bulkSetAccount("expense", [ids.expense], null)).toEqual({ count: 0 });
    await expect(updateRecurringAmount(ids.recurring, 1)).rejects.toThrow("NOT_FOUND");
    await removeRecurring(ids.recurring);
    await expect(setCategoryBudget(ids.category, 1)).rejects.toThrow("NOT_FOUND");

    expect(await snapshot()).toBe(before);
  });

  it("Bob cannot attach his transactions to Alice's account", async () => {
    signInAs(bob);
    await expect(createExpense({ date: "2026-12-06", description: "X", category: "Other", amount: 1, status: "Paid", accountId: ids.livret })).rejects.toThrow("UNKNOWN_ACCOUNT");
    await expect(updateExpense(ids.bobExpense, { date: "2026-12-05", description: "CB FICTIVE", category: "Other", amount: 5, status: "Paid", accountId: ids.livret })).rejects.toThrow("UNKNOWN_ACCOUNT");
    await expect(bulkSetAccount("expense", [ids.bobExpense], ids.livret)).rejects.toThrow("UNKNOWN_ACCOUNT");
    await expect(importTransactions([{ date: "2026-12-07", amount: 1, type: "expense", description: "X", category: "Other" }], ids.livret)).rejects.toThrow("UNKNOWN_ACCOUNT");
  });

  it("works for the owner: move, back to main, delete an account, series decisions", async () => {
    signInAs(alice);
    expect(await bulkSetAccount("income", [ids.income], ids.livret)).toEqual({ count: 1 });
    expect(await bulkSetAccount("income", [ids.income], ids.main)).toEqual({ count: 1 });
    expect((await getUserData()).incomes.find((i) => i.id === ids.income)?.accountId).toBeUndefined();
    await expect(deleteAccount(ids.main)).rejects.toThrow("CANNOT_DELETE_MAIN");
    await deleteAccount(ids.livret);
    const s = await getUserData();
    // The transaction is kept and goes back to the main account.
    expect(s.expenses.find((e) => e.id === ids.expense)?.accountId).toBeUndefined();
    expect(s.bankAccounts.map((a) => a.id)).toEqual([ids.main]);

    const again = await decideRecurring(series, "dismissed");
    expect([again.id, again.status]).toEqual([ids.recurring, "dismissed"]);
    expect((await updateRecurringAmount(ids.recurring, 860)).amount).toBe(860);
    await removeRecurring(ids.recurring);
    expect((await getUserData()).recurrings).toEqual([]);
  });

  it("unauthenticated calls are refused", async () => {
    signInAs(null);
    await expect(createAccount({ name: "x", balance: 0, balanceDate: "2026-12-01" })).rejects.toThrow("UNAUTHENTICATED");
    await expect(decideRecurring(series, "confirmed")).rejects.toThrow("UNAUTHENTICATED");
    await expect(setCategoryBudget("x", 1)).rejects.toThrow("UNAUTHENTICATED");
    await expect(bulkSetAccount("expense", ["x"], null)).rejects.toThrow("UNAUTHENTICATED");
  });
});
