import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => import("./helpers/session").then((m) => m.headersMock));
vi.mock("@/lib/auth", () => import("./helpers/session").then((m) => m.authMock));

import { prisma } from "@/lib/prisma";
import { getUserData } from "@/lib/data";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { signInAs } from "./helpers/session";

// An account created before phase 2 (category set v1) gets the six new
// default categories once, without touching anything it already has.

let user: TestUser;

beforeAll(async () => {
  user = await createTestUser("legacy");
  await prisma.userPrefs.create({ data: { userId: user.id, defaultCategoriesVersion: 1 } });
  await prisma.category.createMany({
    data: [
      { userId: user.id, type: "expense", name: "Housing", icon: "home", isDefault: true },
      // The user already made their own "Savings" with another icon: kept as is.
      { userId: user.id, type: "expense", name: "Savings", icon: "tag", isDefault: false },
    ],
  });
  await prisma.expense.create({
    data: { userId: user.id, date: new Date("2026-01-01"), description: "Fictive", category: "Housing", amount: 10 },
  });
});

afterAll(async () => {
  signInAs(null);
  await removeUsers([user]);
  await prisma.$disconnect();
});

describe("new default categories for existing accounts", () => {
  it("adds the missing ones once and leaves existing data alone", async () => {
    signInAs(user);
    const s = await getUserData();
    const names = s.expenseCategories.map((c) => c.name).sort();
    expect(names).toEqual(["Bank Fees", "Donations", "Family", "Housing", "Insurance", "Savings", "Subscriptions"]);
    expect(s.expenseCategories.find((c) => c.name === "Savings")).toMatchObject({ icon: "tag", isDefault: false });
    expect(s.expenses).toHaveLength(1);
    const prefs = await prisma.userPrefs.findUniqueOrThrow({ where: { userId: user.id } });
    expect(prefs.defaultCategoriesVersion).toBe(2);
  });

  it("does not bring back a category the user deleted", async () => {
    await prisma.category.deleteMany({ where: { userId: user.id, name: "Family" } });
    signInAs(user);
    const s = await getUserData();
    expect(s.expenseCategories.some((c) => c.name === "Family")).toBe(false);
  });
});
