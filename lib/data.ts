import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { DEFAULT_PREFS } from "@/lib/seed";
import { parisToday } from "@/lib/dates";
import type { FinanceSnapshot } from "@/store/useFinanceStore";
import type { ConversionState } from "@/types";
import {
  serializeIncome,
  serializeExpense,
  serializeGoal,
  serializeCategory,
  serializePrefs,
  serializeImportProfile,
  serializeRule,
  serializeTransfer,
  serializeAccount,
  serializeRecurring,
  serializeTontine,
  serializeOccurrence,
} from "@/lib/serialize";
import { syncOccurrences } from "@/lib/schedule-server";
import { ensureDefaultCategories } from "@/lib/user-seed";
import { loadCoupleState } from "@/lib/couple-server";

// ─────────────────────────────────────────────────────────────────────────────
// Server-side data layer (step 6.3)
//
// `getUserData` is THE single, reusable entry point for loading a user's data.
// It runs on the server (per request), derives the userId from the Better Auth
// session (never from the client), loads every entity scoped to that user, and
// returns a fully serialized `FinanceSnapshot` ready to hydrate the Zustand
// cache. The `(app)` layout calls it once and passes the result to the
// StoreHydrator. Pages never query Prisma directly.
// ─────────────────────────────────────────────────────────────────────────────

export async function getUserData(): Promise<FinanceSnapshot> {
  const session = await auth.api.getSession({ headers: await headers() });
  // The proxy already gates the (app) routes; this is defence in depth.
  if (!session) redirect("/login");

  const userId = session.user.id;

  // Accounts created before a new default category set get it once.
  const version = await prisma.userPrefs.findUnique({
    where: { userId },
    select: { defaultCategoriesVersion: true },
  });
  if (version) await ensureDefaultCategories(userId, version.defaultCategoriesVersion);

  // Phase 5: this month's occurrences of the confirmed series, and the links
  // to operations already imported (idempotent).
  await syncOccurrences(userId);

  const transferSelect = { select: { id: true, status: true } } as const;
  // Phase 5.2: hidden items whose month has started (in Paris) are shown again;
  // their rows are no longer needed.
  await prisma.forecastHide.deleteMany({ where: { userId, month: { lte: parisToday().slice(0, 7) } } });

  const [incomes, expenses, goals, categories, importProfiles, prefs, rules, transfers, accounts, recurrings, tontines, couple, occurrences, conversion, hides] = await Promise.all([
    prisma.income.findMany({ where: { userId }, orderBy: { date: "desc" }, include: { transfer: transferSelect } }),
    prisma.expense.findMany({ where: { userId }, orderBy: { date: "desc" }, include: { transfer: transferSelect } }),
    prisma.savingsGoal.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.category.findMany({ where: { userId }, orderBy: { name: "asc" } }),
    prisma.importProfile.findMany({ where: { userId }, orderBy: { name: "asc" } }),
    prisma.userPrefs.findUnique({ where: { userId } }),
    prisma.categoryRule.findMany({ where: { userId }, orderBy: { keyword: "asc" } }),
    prisma.transfer.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    prisma.bankAccount.findMany({ where: { userId }, orderBy: [{ isMain: "desc" }, { name: "asc" }] }),
    prisma.recurring.findMany({ where: { userId }, orderBy: { label: "asc" } }),
    prisma.tontine.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
    loadCoupleState(userId, session.user.email ?? ""),
    prisma.occurrence.findMany({ where: { userId }, orderBy: { dueDate: "asc" } }),
    prisma.legacyConversion.findFirst({ where: { userId }, orderBy: { createdAt: "desc" } }),
    prisma.forecastHide.findMany({ where: { userId }, orderBy: [{ month: "asc" }, { itemKey: "asc" }] }),
  ]);

  const allCategories = categories.map(serializeCategory);

  return {
    incomes: incomes.map(serializeIncome),
    expenses: expenses.map(serializeExpense),
    savingsGoals: goals.map(serializeGoal),
    incomeCategories: allCategories.filter((c) => c.type === "income"),
    expenseCategories: allCategories.filter((c) => c.type === "expense"),
    importProfiles: importProfiles.map(serializeImportProfile),
    categoryRules: rules.map(serializeRule),
    transfers: transfers.map(serializeTransfer),
    bankAccounts: accounts.map(serializeAccount),
    recurrings: recurrings.map(serializeRecurring),
    tontines: tontines.map(serializeTontine),
    occurrences: occurrences.map(serializeOccurrence),
    conversion: conversion ? conversionState(conversion) : null,
    forecastHides: hides.map((h) => ({ month: h.month, key: h.itemKey })),
    couple,
    prefs: prefs
      ? serializePrefs(prefs)
      : { ...DEFAULT_PREFS, displayName: session.user.name ?? DEFAULT_PREFS.displayName },
  };
}

/** What the user is told about a conversion they can still undo. */
function conversionState(row: { id: string; createdAt: Date; snapshot: unknown }): ConversionState {
  const snap = row.snapshot as { expenses?: unknown[]; createdRecurrings?: unknown[]; createdOccurrences?: unknown[] };
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    expenses: snap.expenses?.length ?? 0,
    charges: snap.createdRecurrings?.length ?? 0,
    occurrences: snap.createdOccurrences?.length ?? 0,
  };
}
