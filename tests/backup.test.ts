import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

import { prisma } from "@/lib/prisma";
import { getUserData } from "@/lib/data";
import { seedDefaultsForUser } from "@/lib/user-seed";
import { exportUserData, restoreUserData, type BackupFile } from "@/app/actions/backup";
import { createAccount } from "@/app/actions/accounts";
import { createExpense } from "@/app/actions/expenses";
import { createIncome } from "@/app/actions/incomes";
import { createGoal } from "@/app/actions/goals";
import { setCategoryBudget } from "@/app/actions/categories";
import { saveRule } from "@/app/actions/rules";
import { confirmTransfer } from "@/app/actions/transfers";
import { decideRecurring } from "@/app/actions/recurring";
import { createTontine, setPotReceived, setRoundPaid } from "@/app/actions/tontines";
import { saveImportProfile } from "@/app/actions/import-profiles";
import { acceptInvite, sendInvite } from "@/app/actions/couple";
import { NO_SHARES } from "@/lib/couple";
import type { FinanceSnapshot } from "@/store/useFinanceStore";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { signInAs } from "./helpers/session";

// Backup → restore keeps every kind of data (phases 1–4) and the links between
// them (operation → account, transfer → both legs), with fresh ids. Fictitious
// data only, on the *_test database.

let alice: TestUser;
let bob: TestUser;

const mapping = {
  amountMode: "single" as const, dateColumn: "Date", amountColumn: "Amount", expenseSign: "negative" as const,
  debitColumn: null, creditColumn: null, descriptionColumns: ["Label"], categoryColumn: null, labelCleanup: "",
  dateFormat: "auto" as const, decimalSeparator: "," as const, thousandsSeparator: " " as const,
};

// Snapshot without ids: links are replaced by the names they point to.
function normalize(s: FinanceSnapshot) {
  const account = new Map(s.bankAccounts.map((a) => [a.id, a.name]));
  const income = new Map(s.incomes.map((i) => [i.id, i.source]));
  const expense = new Map(s.expenses.map((e) => [e.id, e.description]));
  const strip = <T extends { id: string }>(x: T): Omit<T, "id"> => { const rest: Partial<T> = { ...x }; delete rest.id; return rest as Omit<T, "id">; };
  const sort = <T,>(xs: T[]) => xs.map((x) => JSON.stringify(x)).sort();
  return {
    incomes: sort(s.incomes.map(({ transferId, accountId, ...i }) => ({ ...strip(i), account: accountId && account.get(accountId), transfer: !!transferId }))),
    expenses: sort(s.expenses.map(({ transferId, accountId, ...e }) => ({ ...strip(e), account: accountId && account.get(accountId), transfer: !!transferId }))),
    savingsGoals: sort(s.savingsGoals.map(strip)),
    categories: sort([...s.incomeCategories, ...s.expenseCategories].map(strip)),
    importProfiles: sort(s.importProfiles.map(strip)),
    categoryRules: sort(s.categoryRules.map(strip)),
    transfers: sort(s.transfers.map((t) => ({ status: t.status, expense: expense.get(t.expenseId), income: income.get(t.incomeId) }))),
    bankAccounts: sort(s.bankAccounts.map(strip)),
    recurrings: sort(s.recurrings.map(strip)),
    tontines: sort(s.tontines.map(strip)),
    prefs: s.prefs,
  };
}

let backup: BackupFile;

beforeAll(async () => {
  alice = await createTestUser("aliceb");
  bob = await createTestUser("bobb");
  await seedDefaultsForUser(alice.id);
  await seedDefaultsForUser(bob.id);

  signInAs(alice);
  await createAccount({ name: "Compte fictif", balance: 1000, balanceDate: "2026-12-01" });
  const livret = await createAccount({ name: "Livret fictif", balance: 500, balanceDate: "2026-12-01" });
  const out = await createExpense({ date: "2026-12-05", description: "VIR VERS LIVRET FICTIF", category: "Other", amount: 100, status: "Paid" });
  const inc = await createIncome({ date: "2026-12-05", source: "VIR DEPUIS COMPTE FICTIF", category: "Other", amount: 100, accountId: livret.id });
  await createExpense({ date: "2026-12-06", description: "COURSES FICTIVES", category: "Food & Dining", amount: 60, status: "Paid", sharedPercent: 50 });
  await confirmTransfer({ expenseId: out.id, incomeId: inc.id });
  await createGoal({ name: "Voyage fictif", icon: "plane", saved: 10, target: 100, targetDate: "2027-06-01", shared: true });
  const housing = (await getUserData()).expenseCategories.find((c) => c.name === "Housing")!;
  await setCategoryBudget(housing.id, 900);
  await saveRule({ type: "expense", keyword: "courses fictives", category: "Food & Dining" });
  await decideRecurring(
    { type: "expense", signature: "loyer fictif", label: "PRLV LOYER FICTIF", category: "Housing", amount: 850, frequency: "monthly", lastDate: "2026-12-03" },
    "confirmed",
  );
  const tontine = await createTontine({
    name: "Tontine fictive", contribution: 50, frequency: "monthly", startDate: "2026-11-01", participants: ["Moi", "Awa", "Jean"], myTurn: 2, repeat: true,
  });
  await setRoundPaid(tontine.id, 1, true);
  await setRoundPaid(tontine.id, 4, true); // cycle 2
  await setPotReceived(tontine.id, true, 2);
  await saveImportProfile({ name: "Banque fictive", config: mapping });

  // Alice and Bob are a couple: the link must survive a restore, untouched.
  await sendInvite(bob.email, { ...NO_SHARES, charges: true });
  signInAs(bob);
  await acceptInvite((await getUserData()).couple.received[0].id, NO_SHARES);
  signInAs(alice);

  backup = await exportUserData();
});

afterAll(async () => {
  await removeUsers([alice, bob]);
});

describe("backup and restore", () => {
  it("exports every kind of data, but not the couple space", () => {
    const d = backup.data;
    expect(backup.version).toBe(3);
    expect("couple" in d).toBe(false);
    expect(JSON.stringify(backup)).not.toContain(bob.email);
    expect(d.bankAccounts).toHaveLength(2);
    expect(d.transfers).toHaveLength(1);
    expect(d.categoryRules).toHaveLength(1);
    expect(d.recurrings).toHaveLength(1);
    expect(d.tontines[0]).toMatchObject({ repeat: true, paidRounds: [1, 4], receivedCycles: [2] });
    expect(d.importProfiles).toHaveLength(1);
  });

  it("restores everything with its links, under fresh ids", async () => {
    const before = await getUserData();
    // Wipe a few things to prove the restore really puts them back.
    await prisma.tontine.deleteMany({ where: { userId: alice.id } });
    await prisma.categoryRule.deleteMany({ where: { userId: alice.id } });
    await prisma.income.deleteMany({ where: { userId: alice.id } });

    const after = await restoreUserData(backup);
    expect(normalize(after)).toEqual(normalize(before));

    // Fresh ids, and the operation still points to the savings account.
    expect(after.bankAccounts.map((a) => a.id)).not.toContain(before.bankAccounts[1].id);
    const livret = after.bankAccounts.find((a) => a.name === "Livret fictif")!;
    expect(after.incomes.find((i) => i.source === "VIR DEPUIS COMPTE FICTIF")!.accountId).toBe(livret.id);
    expect(after.bankAccounts.filter((a) => a.isMain).map((a) => a.name)).toEqual(["Compte fictif"]);
    expect(after.expenses.find((e) => e.description === "COURSES FICTIVES")!.sharedPercent).toBe(50);

    // The couple link is untouched.
    expect(after.couple.link?.status).toBe("accepted");
  });

  it("is idempotent: restoring the same file twice gives the same data", async () => {
    const once = await restoreUserData(backup);
    const twice = await restoreUserData(backup);
    expect(normalize(twice)).toEqual(normalize(once));
  });

  it("keeps newer data when restoring an older (version 1) backup", async () => {
    const d = backup.data;
    const v1 = {
      app: "MyFinance", version: 1, exportedAt: backup.exportedAt,
      data: {
        incomes: d.incomes, expenses: d.expenses, savingsGoals: d.savingsGoals,
        incomeCategories: d.incomeCategories, expenseCategories: d.expenseCategories, prefs: d.prefs,
      },
    };
    const after = await restoreUserData(v1);
    expect(after.tontines).toHaveLength(1);
    expect(after.bankAccounts).toHaveLength(2);
    expect(after.categoryRules).toHaveLength(1);
    expect(after.recurrings).toHaveLength(1);
    expect(after.importProfiles).toHaveLength(1);
    expect(after.incomes).toHaveLength(d.incomes.length);
  });

  it("restores a tontine from an older backup (only `received`, no cycles)", async () => {
    const old = {
      name: "Tontine fictive", contribution: 50, frequency: "monthly", startDate: "2026-11-01",
      participants: ["Moi", "Awa", "Jean"], myTurn: 2, paidRounds: [1, 2, 9], received: true,
    };
    const after = await restoreUserData({ data: { ...backup.data, tontines: [old] } });
    // Not repeating: round 9 does not exist; my own round 2 is kept (ignored in the amounts).
    expect(after.tontines.map((t) => [t.repeat, t.paidRounds, t.receivedCycles])).toEqual([[false, [1, 2], [1]]]);
    await restoreUserData(backup);
  });

  it("drops transfers whose legs are missing and repairs the main account", async () => {
    const d = backup.data;
    const broken = {
      ...d,
      bankAccounts: d.bankAccounts.map((a) => ({ ...a, isMain: false })),
      transfers: [...d.transfers, { id: "x", expenseId: "missing", incomeId: d.incomes[0].id, status: "confirmed" }],
    };
    const after = await restoreUserData({ data: broken });
    expect(after.transfers).toHaveLength(1);
    expect(after.bankAccounts.filter((a) => a.isMain)).toHaveLength(1);
  });

  it("rejects an invalid file without touching anything", async () => {
    const before = normalize(await getUserData());
    await expect(restoreUserData({ data: { ...backup.data, tontines: [{ name: "x" }] } })).rejects.toThrow();
    expect(normalize(await getUserData())).toEqual(before);
  });

  it("never touches another user's data", async () => {
    signInAs(bob);
    const bobBefore = normalize(await getUserData());
    signInAs(alice);
    await restoreUserData(backup);
    signInAs(bob);
    expect(normalize(await getUserData())).toEqual(bobBefore);
  });
});
