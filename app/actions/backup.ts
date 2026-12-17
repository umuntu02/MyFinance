"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { CategoryType, Prisma } from "@/generated/client";
import { getUserData } from "@/lib/data";
import { resetUserToDefaults } from "@/lib/user-seed";
import { mappingSchema } from "@/lib/import-mapping-schema";
import type { FinanceSnapshot } from "@/store/useFinanceStore";
import { requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Backup / Restore / Reset
//
// Export  — serialises every entity of the CURRENT user into one JSON file:
//           incomes, expenses, goals, categories (with budgets), prefs, import
//           profiles, category rules, transfers, bank accounts, recurring
//           payments (with their scheduled occurrences, phase 5) and tontines.
//           The couple space is NOT exported: it links two people and holds
//           the partner's name and e-mail; the undo record of the "À payer"
//           conversion is not exported either (it refers to old ids), nor
//           the forecast items hidden until next month (display only).
// Restore — validates an uploaded backup (zod) and REPLACES the current user's
//           data in a single Prisma transaction. Strictly userId-scoped.
//           Incoming ids are never reused: fresh ids are generated and the
//           links (operation → account, transfer → expense/income) are
//           remapped. Sections absent from the file (older backups) leave the
//           matching current rows untouched. The couple link is never touched.
// Reset   — wipes the user's data and restores default categories + prefs.
// ─────────────────────────────────────────────────────────────────────────────

export type BackupData = Omit<FinanceSnapshot, "couple" | "conversion" | "forecastHides">;

export type BackupFile = {
  app: "MyFinance";
  version: number;
  exportedAt: string;
  data: BackupData;
};

export async function exportUserData(): Promise<BackupFile> {
  await requireUserId(); // getUserData re-checks too; explicit for clarity.
  const snapshot: Partial<FinanceSnapshot> = await getUserData();
  delete snapshot.couple;
  delete snapshot.conversion;
  delete snapshot.forecastHides;
  return {
    app: "MyFinance",
    version: 3,
    exportedAt: new Date().toISOString(),
    data: snapshot as BackupData,
  };
}

// ── Restore validation ────────────────────────────────────────────────────────

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date");
const refId = z.string().min(1).max(100).optional();
const money = z.number().finite().nonnegative().max(1e10);

const categorySchema = z.object({
  name: z.string().trim().min(1).max(60),
  icon: z.string().trim().min(1).max(60),
  type: z.enum(["income", "expense"]),
  isDefault: z.boolean().optional(),
  monthlyBudget: money.nullish(),
});

const incomeSchema = z.object({
  id: refId,
  date: dateString,
  source: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(100),
  amount: money,
  notes: z.string().trim().max(1000).nullish(),
  accountId: refId.nullable(),
});

const expenseSchema = z.object({
  id: refId,
  date: dateString,
  description: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(100),
  amount: money,
  status: z.enum(["Paid", "Pending"]),
  accountId: refId.nullable(),
  sharedPercent: z.number().int().min(0).max(100).nullish(),
});

const goalSchema = z.object({
  name: z.string().trim().min(1).max(200),
  icon: z.string().trim().min(1).max(60),
  saved: money,
  target: z.number().finite().positive().max(1e10),
  targetDate: dateString,
  shared: z.boolean().optional(),
});

const prefsSchema = z
  .object({
    currency: z.string().trim().min(1).max(8),
    language: z.string().trim().min(2).max(8),
    theme: z.enum(["light", "dark", "system"]),
    displayName: z.string().trim().max(120),
    monthlyBudget: z.number().finite().nonnegative(),
    hideNextMonth: z.boolean(),
  })
  .partial();

const importProfileSchema = z.object({ name: z.string().trim().min(1).max(60), config: mappingSchema });

const ruleSchema = z.object({
  type: z.enum(["income", "expense"]),
  keyword: z.string().trim().min(1).max(100),
  category: z.string().trim().min(1).max(100),
});

const transferSchema = z.object({
  expenseId: z.string().min(1).max(100),
  incomeId: z.string().min(1).max(100),
  status: z.enum(["confirmed", "dismissed"]),
});

const accountSchema = z.object({
  id: refId,
  name: z.string().trim().min(1).max(60),
  isMain: z.boolean().optional(),
  balance: z.number().finite().min(-1e10).max(1e10),
  balanceDate: dateString,
});

const recurringSchema = z.object({
  id: refId,
  type: z.enum(["income", "expense"]),
  signature: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(100),
  amount: money,
  frequency: z.enum(["weekly", "monthly"]),
  lastDate: dateString,
  status: z.enum(["confirmed", "dismissed"]),
  // Phase 5 (absent from older backups).
  dayOfMonth: z.number().int().min(1).max(31).nullish(),
  keywords: z.array(z.string().trim().min(1).max(60)).max(5).default([]),
  variableAmount: z.boolean().default(false),
  paused: z.boolean().default(false),
  endDate: dateString.nullish(),
  accountId: refId.nullable(),
});

const occurrenceSchema = z.object({
  recurringId: z.string().min(1).max(100),
  period: z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/),
  dueDate: dateString,
  amount: money,
  status: z.enum(["due", "paid", "cancelled"]),
  paidAmount: money.nullish(),
  paidOn: dateString.nullish(),
  method: z.enum(["bank", "cash"]).nullish(),
  expenseId: refId.nullable(),
  incomeId: refId.nullable(),
  rejected: z.array(z.string().max(100)).max(200).default([]),
});

const MAX_ROUND = 5000;
const tontineSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    contribution: z.number().finite().positive().max(1e9),
    frequency: z.enum(["weekly", "monthly"]),
    startDate: dateString,
    participants: z.array(z.string().trim().min(1).max(60)).min(2).max(60),
    myTurn: z.number().int().min(1),
    repeat: z.boolean().default(false),
    paidRounds: z.array(z.number().int().min(1).max(MAX_ROUND)).max(MAX_ROUND).default([]),
    // Older backups only have `received` (pot of cycle 1).
    received: z.boolean().default(false),
    receivedCycles: z.array(z.number().int().min(1).max(MAX_ROUND)).max(MAX_ROUND).default([]),
  })
  .refine((t) => t.myTurn <= t.participants.length, { message: "INVALID_TURN", path: ["myTurn"] });

// Sections added after version 1 are optional: absent = keep the current rows.
const backupData = z.object({
  incomes: z.array(incomeSchema).default([]),
  expenses: z.array(expenseSchema).default([]),
  savingsGoals: z.array(goalSchema).default([]),
  incomeCategories: z.array(categorySchema).default([]),
  expenseCategories: z.array(categorySchema).default([]),
  prefs: prefsSchema.optional(),
  importProfiles: z.array(importProfileSchema).optional(),
  categoryRules: z.array(ruleSchema).optional(),
  transfers: z.array(transferSchema).optional(),
  bankAccounts: z.array(accountSchema).max(50).optional(),
  recurrings: z.array(recurringSchema).optional(),
  tontines: z.array(tontineSchema).max(100).optional(),
  occurrences: z.array(occurrenceSchema).max(20000).optional(),
});

type ParsedBackup = z.infer<typeof backupData>;

// Bank accounts with fresh ids: duplicate names merged, exactly one main
// account (the first flagged one, else the first). Returns the rows to insert
// and a map old id → new id, where operations of the main account map to null
// (the main account is stored as NULL on operations).
function planAccounts(userId: string, accounts: NonNullable<ParsedBackup["bankAccounts"]>) {
  const rows: Prisma.BankAccountCreateManyInput[] = [];
  const byName = new Map<string, string>();
  const idMap = new Map<string, string | null>();
  const mainIndex = Math.max(0, accounts.findIndex((a) => a.isMain));
  const mainName = accounts[mainIndex]?.name.toLowerCase();
  for (const a of accounts) {
    const key = a.name.toLowerCase();
    let id = byName.get(key);
    if (!id) {
      id = randomUUID();
      byName.set(key, id);
      rows.push({ id, userId, name: a.name, isMain: key === mainName, balance: a.balance, balanceDate: new Date(a.balanceDate) });
    }
    if (a.id) idMap.set(a.id, key === mainName ? null : id);
  }
  return { rows, idMap };
}

export async function restoreUserData(input: unknown): Promise<FinanceSnapshot> {
  const userId = await requireUserId();

  // Accept either the wrapped backup file ({ version, data }) or a raw snapshot.
  const raw =
    input && typeof input === "object" && "data" in input
      ? (input as { data: unknown }).data
      : input;
  const data = backupData.parse(raw);

  const categories = [...data.incomeCategories, ...data.expenseCategories];

  // Accounts: from the file when present, otherwise the current ones (kept).
  let accountMap: Map<string, string | null>;
  let accountRows: Prisma.BankAccountCreateManyInput[] = [];
  if (data.bankAccounts) {
    ({ rows: accountRows, idMap: accountMap } = planAccounts(userId, data.bankAccounts));
  } else {
    const current = await prisma.bankAccount.findMany({ where: { userId }, select: { id: true, isMain: true } });
    accountMap = new Map(current.map((a) => [a.id, a.isMain ? null : a.id]));
  }
  const accountOf = (id: string | null | undefined) => (id ? (accountMap.get(id) ?? null) : null);

  // Fresh ids for operations, remembered so transfers can be relinked.
  const incomeIds = new Map<string, string>();
  const expenseIds = new Map<string, string>();
  const incomeRows = data.incomes.map((i) => {
    const id = randomUUID();
    if (i.id) incomeIds.set(i.id, id);
    return {
      id, userId, date: new Date(i.date), source: i.source, category: i.category, amount: i.amount,
      notes: i.notes ?? null, accountId: accountOf(i.accountId),
    };
  });
  const expenseRows = data.expenses.map((e) => {
    const id = randomUUID();
    if (e.id) expenseIds.set(e.id, id);
    return {
      id, userId, date: new Date(e.date), description: e.description, category: e.category, amount: e.amount,
      status: e.status, accountId: accountOf(e.accountId), sharedPercent: e.sharedPercent ?? null,
    };
  });

  // A transfer needs both legs in the file; each leg belongs to one transfer.
  const usedExpenses = new Set<string>();
  const usedIncomes = new Set<string>();
  const transferRows: Prisma.TransferCreateManyInput[] = [];
  for (const t of data.transfers ?? []) {
    const expenseId = expenseIds.get(t.expenseId);
    const incomeId = incomeIds.get(t.incomeId);
    if (!expenseId || !incomeId || usedExpenses.has(expenseId) || usedIncomes.has(incomeId)) continue;
    usedExpenses.add(expenseId);
    usedIncomes.add(incomeId);
    transferRows.push({ userId, expenseId, incomeId, status: t.status });
  }

  // Phase 5: series with fresh ids, then their occurrences relinked to the
  // new series and operations (an operation settles one occurrence at most).
  const recurringIds = new Map<string, string>();
  const recurringRows: Prisma.RecurringCreateManyInput[] = [];
  const signatures = new Set<string>();
  for (const r of data.recurrings ?? []) {
    const key = `${r.type}|${r.signature}`;
    if (signatures.has(key)) continue;
    signatures.add(key);
    const id = randomUUID();
    if (r.id) recurringIds.set(r.id, id);
    recurringRows.push({
      id, userId, type: r.type as CategoryType, signature: r.signature, label: r.label, category: r.category,
      amount: r.amount, frequency: r.frequency, lastDate: new Date(r.lastDate), status: r.status,
      dayOfMonth: r.dayOfMonth ?? null, keywords: r.keywords, variableAmount: r.variableAmount, paused: r.paused,
      endDate: r.endDate ? new Date(r.endDate) : null, accountId: accountOf(r.accountId),
    });
  }
  const occurrenceRows: Prisma.OccurrenceCreateManyInput[] = [];
  const periods = new Set<string>();
  const settled = new Set<string>();
  for (const o of data.occurrences ?? []) {
    const recurringId = recurringIds.get(o.recurringId);
    if (!recurringId || periods.has(`${recurringId}|${o.period}`)) continue;
    periods.add(`${recurringId}|${o.period}`);
    const expenseId = o.expenseId ? expenseIds.get(o.expenseId) : undefined;
    const incomeId = o.incomeId ? incomeIds.get(o.incomeId) : undefined;
    const link = expenseId ?? incomeId;
    const linked = link && !settled.has(link) ? link : undefined;
    if (linked) settled.add(linked);
    occurrenceRows.push({
      userId, recurringId, period: o.period, dueDate: new Date(o.dueDate), amount: o.amount, status: o.status,
      paidAmount: o.paidAmount ?? null, paidOn: o.paidOn ? new Date(o.paidOn) : null, method: o.method ?? null,
      expenseId: linked && linked === expenseId ? linked : null,
      incomeId: linked && linked === incomeId ? linked : null,
      rejected: o.rejected.map((x) => expenseIds.get(x) ?? incomeIds.get(x)).filter((x): x is string => Boolean(x)),
    });
  }

  await prisma.$transaction([
    // Occurrences point at operations that are replaced below: always cleared
    // (the current month's are recreated on load). The conversion record
    // refers to old ids: dropped.
    prisma.occurrence.deleteMany({ where: { userId } }),
    prisma.legacyConversion.deleteMany({ where: { userId } }),
    prisma.forecastHide.deleteMany({ where: { userId } }),
    // Clear what the file replaces (transfers go with their operations)…
    prisma.income.deleteMany({ where: { userId } }),
    prisma.expense.deleteMany({ where: { userId } }),
    prisma.savingsGoal.deleteMany({ where: { userId } }),
    prisma.category.deleteMany({ where: { userId } }),
    ...(data.bankAccounts ? [prisma.bankAccount.deleteMany({ where: { userId } })] : []),
    ...(data.importProfiles ? [prisma.importProfile.deleteMany({ where: { userId } })] : []),
    ...(data.categoryRules ? [prisma.categoryRule.deleteMany({ where: { userId } })] : []),
    ...(data.recurrings ? [prisma.recurring.deleteMany({ where: { userId } })] : []),
    ...(data.tontines ? [prisma.tontine.deleteMany({ where: { userId } })] : []),
    // …then re-insert from the backup.
    prisma.category.createMany({
      data: categories.map((c) => ({
        userId,
        name: c.name,
        icon: c.icon,
        type: c.type as CategoryType,
        isDefault: c.isDefault ?? false,
        monthlyBudget: c.type === "expense" ? (c.monthlyBudget ?? null) : null,
      })),
      skipDuplicates: true,
    }),
    prisma.bankAccount.createMany({ data: accountRows }),
    prisma.income.createMany({ data: incomeRows }),
    prisma.expense.createMany({ data: expenseRows }),
    prisma.transfer.createMany({ data: transferRows }),
    prisma.savingsGoal.createMany({
      data: data.savingsGoals.map((g) => ({
        userId,
        name: g.name,
        icon: g.icon,
        saved: g.saved,
        target: g.target,
        targetDate: new Date(g.targetDate),
        shared: g.shared ?? false,
      })),
    }),
    prisma.importProfile.createMany({
      data: (data.importProfiles ?? []).map((p) => ({ userId, name: p.name, config: p.config })),
      skipDuplicates: true,
    }),
    prisma.categoryRule.createMany({
      data: (data.categoryRules ?? []).map((r) => ({ userId, type: r.type as CategoryType, keyword: r.keyword, category: r.category })),
      skipDuplicates: true,
    }),
    prisma.recurring.createMany({ data: recurringRows, skipDuplicates: true }),
    prisma.occurrence.createMany({ data: occurrenceRows, skipDuplicates: true }),
    prisma.tontine.createMany({
      data: (data.tontines ?? []).map((t) => ({
        userId, name: t.name, contribution: t.contribution, frequency: t.frequency, startDate: new Date(t.startDate),
        participants: t.participants, myTurn: t.myTurn, repeat: t.repeat,
        paidRounds: [...new Set(t.repeat ? t.paidRounds : t.paidRounds.filter((r) => r <= t.participants.length))].sort((a, b) => a - b),
        received: t.received || t.receivedCycles.includes(1),
        receivedCycles: [...new Set([...t.receivedCycles, ...(t.received ? [1] : [])])].sort((a, b) => a - b),
      })),
    }),
    ...(data.prefs
      ? [
          prisma.userPrefs.upsert({
            where: { userId },
            update: data.prefs,
            create: { userId, ...data.prefs },
          }),
        ]
      : []),
  ]);

  return getUserData();
}

export async function resetUserData(): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  await resetUserToDefaults(userId);
  return getUserData();
}
