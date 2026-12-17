import { prisma } from "@/lib/prisma";
import { CategoryType } from "@/generated/client";
import { SEED_INCOMES, SEED_EXPENSES, SEED_GOALS } from "@/lib/seed";

// ─────────────────────────────────────────────────────────────────────────────
// Per-user seeding (step 6.2)
//
// A brand-new account starts blank: only the default categories + preferences
// are created at sign-up (see `seedDefaultsForUser`, wired into the Better Auth
// `user.create.after` hook). The 18 demo incomes / 98 demo expenses are NOT
// seeded — they are opt-in through the "Load demo data" button in Settings
// (`loadDemoDataForUser`).
// ─────────────────────────────────────────────────────────────────────────────

// Default categories, mirroring the icons used in lib/selectors.ts.
export const DEFAULT_INCOME_CATEGORIES: { name: string; icon: string }[] = [
  { name: "Salary", icon: "briefcase" },
  { name: "Freelance", icon: "code-2" },
  { name: "Investment", icon: "trending-up" },
  { name: "Bonus", icon: "gift" },
  { name: "Other", icon: "circle-dot" },
];

export const DEFAULT_EXPENSE_CATEGORIES: { name: string; icon: string }[] = [
  { name: "Housing", icon: "home" },
  { name: "Food & Dining", icon: "utensils" },
  { name: "Transport", icon: "car" },
  { name: "Utilities", icon: "zap" },
  { name: "Entertainment", icon: "tv-2" },
  { name: "Healthcare", icon: "heart-pulse" },
  { name: "Shopping", icon: "shopping-bag" },
  { name: "Family", icon: "users" },
  { name: "Donations", icon: "heart-handshake" },
  { name: "Subscriptions", icon: "repeat" },
  { name: "Insurance", icon: "shield-check" },
  { name: "Bank Fees", icon: "landmark" },
  { name: "Savings", icon: "piggy-bank" },
  { name: "Other", icon: "circle-dot" },
];

// Version of the default category set. v2 (phase 2) added the categories
// below; accounts created before get them once through ensureDefaultCategories.
export const DEFAULT_CATEGORIES_VERSION = 2;
const ADDED_IN_V2 = ["Family", "Donations", "Subscriptions", "Insurance", "Bank Fees", "Savings"];

/**
 * Give an existing account the default categories added since it was created,
 * once. Only ADDS missing rows (skipDuplicates: a category the user already
 * has, even with the same name, is left untouched) and never re-adds one the
 * user deleted afterwards, thanks to the version stored in UserPrefs.
 */
export async function ensureDefaultCategories(userId: string, version: number): Promise<boolean> {
  if (version >= DEFAULT_CATEGORIES_VERSION) return false;
  await prisma.$transaction([
    prisma.category.createMany({
      data: DEFAULT_EXPENSE_CATEGORIES.filter((c) => ADDED_IN_V2.includes(c.name)).map((c) => ({
        ...c,
        type: CategoryType.expense,
        isDefault: true,
        userId,
      })),
      skipDuplicates: true,
    }),
    prisma.userPrefs.updateMany({
      where: { userId, defaultCategoriesVersion: { lt: DEFAULT_CATEGORIES_VERSION } },
      data: { defaultCategoriesVersion: DEFAULT_CATEGORIES_VERSION },
    }),
  ]);
  return true;
}

/**
 * Seed the starter data for a newly created account: default income/expense
 * categories (marked `isDefault`) and a default UserPrefs row. Idempotent.
 */
export async function seedDefaultsForUser(userId: string, displayName = "") {
  await prisma.$transaction([
    prisma.category.createMany({
      data: [
        ...DEFAULT_INCOME_CATEGORIES.map((c) => ({
          ...c,
          type: CategoryType.income,
          isDefault: true,
          userId,
        })),
        ...DEFAULT_EXPENSE_CATEGORIES.map((c) => ({
          ...c,
          type: CategoryType.expense,
          isDefault: true,
          userId,
        })),
      ],
      skipDuplicates: true,
    }),
    prisma.userPrefs.upsert({
      where: { userId },
      update: {},
      create: {
        userId,
        currency: "USD",
        language: "en",
        theme: "system",
        displayName,
        monthlyBudget: 3500,
        defaultCategoriesVersion: DEFAULT_CATEGORIES_VERSION,
      },
    }),
  ]);
}

/**
 * Reset the current user to a clean default state: wipe all financial data
 * (incomes, expenses, goals) AND custom categories, then re-create the default
 * categories + default UserPrefs. Strictly scoped to `userId` — never touches
 * another user's rows. Backs the "Reset" button in Settings.
 */
export async function resetUserToDefaults(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  const displayName = user?.name ?? "";

  await prisma.$transaction([
    prisma.income.deleteMany({ where: { userId } }),
    prisma.expense.deleteMany({ where: { userId } }),
    prisma.savingsGoal.deleteMany({ where: { userId } }),
    prisma.category.deleteMany({ where: { userId } }),
    prisma.category.createMany({
      data: [
        ...DEFAULT_INCOME_CATEGORIES.map((c) => ({
          ...c,
          type: CategoryType.income,
          isDefault: true,
          userId,
        })),
        ...DEFAULT_EXPENSE_CATEGORIES.map((c) => ({
          ...c,
          type: CategoryType.expense,
          isDefault: true,
          userId,
        })),
      ],
      skipDuplicates: true,
    }),
    prisma.userPrefs.upsert({
      where: { userId },
      update: {
        currency: "USD",
        language: "en",
        theme: "system",
        displayName,
        logoUrl: null,
        avatarUrl: null,
        monthlyBudget: 3500,
        defaultCategoriesVersion: DEFAULT_CATEGORIES_VERSION,
      },
      create: {
        userId,
        currency: "USD",
        language: "en",
        theme: "system",
        displayName,
        monthlyBudget: 3500,
        defaultCategoriesVersion: DEFAULT_CATEGORIES_VERSION,
      },
    }),
  ]);
}

/**
 * Inject the lib/seed.ts demo dataset (incomes, expenses, savings goals) for the
 * current user — ONLY when the account holds no financial record yet.
 *
 * This used to wipe the user's incomes/expenses/goals before seeding, so a
 * single click on "Load demo data" destroyed real data. It now refuses (returns
 * false) as soon as one record exists, and never deletes anything.
 */
export async function loadDemoDataForUser(userId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const existing =
      (await tx.income.count({ where: { userId } })) +
      (await tx.expense.count({ where: { userId } })) +
      (await tx.savingsGoal.count({ where: { userId } }));
    if (existing > 0) return false;

    await tx.income.createMany({
      data: SEED_INCOMES.map((i) => ({
        userId,
        date: new Date(i.date),
        source: i.source,
        category: i.category,
        amount: i.amount,
        notes: i.notes ?? null,
      })),
    });
    await tx.expense.createMany({
      data: SEED_EXPENSES.map((e) => ({
        userId,
        date: new Date(e.date),
        description: e.description,
        category: e.category,
        amount: e.amount,
        status: e.status,
      })),
    });
    await tx.savingsGoal.createMany({
      data: SEED_GOALS.map((g) => ({
        userId,
        name: g.name,
        icon: g.icon,
        saved: g.saved,
        target: g.target,
        targetDate: new Date(g.targetDate),
      })),
    });
    return true;
  });
}
