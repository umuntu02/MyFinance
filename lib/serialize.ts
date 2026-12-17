import type {
  Income,
  Expense,
  SavingsGoal,
  Category,
  UserPrefs,
  ImportProfile,
  ImportMapping,
  CategoryRule,
  TransferLink,
  BankAccount,
  Recurring,
  Tontine,
  Occurrence,
} from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// API boundary serializers (step 6.3)
//
// Prisma returns `Decimal` for money and `Date` for date-only columns. The app
// types use `number` and "YYYY-MM-DD" strings (the localStorage-era convention
// the selectors/formatters still expect), so every row crossing from the DB to
// the client is normalised here. Pure functions — shared by lib/data.ts (bulk
// load) and the Server Actions (single-row results), so the conversion lives in
// exactly one place.
// ─────────────────────────────────────────────────────────────────────────────

type DecimalLike = number | string | { toNumber(): number };

export function toNumber(value: DecimalLike): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  return value.toNumber();
}

// `@db.Date` rows come back as a Date at UTC midnight → take the calendar day.
export function toDateString(value: Date): string {
  return value.toISOString().slice(0, 10);
}

type IncomeRow = {
  id: string;
  date: Date;
  source: string;
  category: string;
  amount: DecimalLike;
  notes: string | null;
  accountId?: string | null;
  transfer?: { id: string; status: string } | null;
};

type ExpenseRow = {
  id: string;
  date: Date;
  description: string;
  category: string;
  amount: DecimalLike;
  status: "Paid" | "Pending";
  sharedPercent?: number | null;
  accountId?: string | null;
  transfer?: { id: string; status: string } | null;
};

type GoalRow = {
  id: string;
  name: string;
  icon: string;
  saved: DecimalLike;
  target: DecimalLike;
  targetDate: Date;
  shared?: boolean;
};

type CategoryRow = {
  id: string;
  name: string;
  icon: string;
  type: "income" | "expense";
  isDefault: boolean;
  monthlyBudget?: DecimalLike | null;
};

type PrefsRow = {
  currency: string;
  language: string;
  theme: string;
  displayName: string;
  logoUrl: string | null;
  avatarUrl: string | null;
  monthlyBudget: DecimalLike;
  hideNextMonth?: boolean;
};

export function serializeIncome(row: IncomeRow): Income {
  return {
    id: row.id,
    date: toDateString(row.date),
    source: row.source,
    category: row.category,
    amount: toNumber(row.amount),
    notes: row.notes ?? undefined,
    ...(row.accountId ? { accountId: row.accountId } : {}),
    ...confirmedTransfer(row.transfer),
  };
}

export function serializeExpense(row: ExpenseRow): Expense {
  return {
    id: row.id,
    date: toDateString(row.date),
    description: row.description,
    category: row.category,
    amount: toNumber(row.amount),
    status: row.status,
    ...(row.sharedPercent != null ? { sharedPercent: row.sharedPercent } : {}),
    ...(row.accountId ? { accountId: row.accountId } : {}),
    ...confirmedTransfer(row.transfer),
  };
}

function confirmedTransfer(t: { id: string; status: string } | null | undefined) {
  return t && t.status === "confirmed" ? { transferId: t.id } : {};
}

export function serializeRule(row: { id: string; type: "income" | "expense"; keyword: string; category: string }): CategoryRule {
  return { id: row.id, type: row.type, keyword: row.keyword, category: row.category };
}

export function serializeTransfer(row: {
  id: string;
  expenseId: string;
  incomeId: string;
  status: "confirmed" | "dismissed";
}): TransferLink {
  return { id: row.id, expenseId: row.expenseId, incomeId: row.incomeId, status: row.status };
}

export function serializeGoal(row: GoalRow): SavingsGoal {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    saved: toNumber(row.saved),
    target: toNumber(row.target),
    targetDate: toDateString(row.targetDate),
    ...(row.shared ? { shared: true } : {}),
  };
}

export function serializeCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    type: row.type,
    isDefault: row.isDefault,
    ...(row.monthlyBudget != null ? { monthlyBudget: toNumber(row.monthlyBudget) } : {}),
  };
}

type ImportProfileRow = {
  id: string;
  name: string;
  config: unknown; // Prisma Json column → already a parsed object
};

export function serializeImportProfile(row: ImportProfileRow): ImportProfile {
  return {
    id: row.id,
    name: row.name,
    // The config shape is validated by zod when written (saveImportProfile), so
    // the stored JSON is trusted to match ImportMapping when read back.
    config: row.config as ImportMapping,
  };
}

export function serializePrefs(row: PrefsRow): UserPrefs {
  return {
    currency: row.currency as UserPrefs["currency"],
    language: row.language as UserPrefs["language"],
    theme: row.theme as UserPrefs["theme"],
    displayName: row.displayName,
    logoUrl: row.logoUrl ?? undefined,
    avatarUrl: row.avatarUrl ?? undefined,
    monthlyBudget: toNumber(row.monthlyBudget),
    hideNextMonth: row.hideNextMonth ?? false,
  };
}

export function serializeAccount(row: {
  id: string;
  name: string;
  isMain: boolean;
  balance: DecimalLike;
  balanceDate: Date;
}): BankAccount {
  return {
    id: row.id,
    name: row.name,
    isMain: row.isMain,
    balance: toNumber(row.balance),
    balanceDate: toDateString(row.balanceDate),
  };
}

export function serializeRecurring(row: {
  id: string;
  type: "income" | "expense";
  signature: string;
  label: string;
  category: string;
  amount: DecimalLike;
  frequency: "weekly" | "monthly";
  lastDate: Date;
  status: "confirmed" | "dismissed";
  dayOfMonth?: number | null;
  keywords?: string[] | null;
  variableAmount?: boolean;
  paused?: boolean;
  endDate?: Date | null;
  accountId?: string | null;
}): Recurring {
  return {
    id: row.id,
    type: row.type,
    signature: row.signature,
    label: row.label,
    category: row.category,
    amount: toNumber(row.amount),
    frequency: row.frequency,
    lastDate: toDateString(row.lastDate),
    status: row.status,
    ...(row.dayOfMonth ? { dayOfMonth: row.dayOfMonth } : {}),
    keywords: row.keywords ?? [],
    variableAmount: row.variableAmount ?? false,
    paused: row.paused ?? false,
    ...(row.endDate ? { endDate: toDateString(row.endDate) } : {}),
    ...(row.accountId ? { accountId: row.accountId } : {}),
  };
}

export function serializeOccurrence(row: {
  id: string;
  recurringId: string;
  period: string;
  dueDate: Date;
  amount: DecimalLike;
  status: "due" | "paid" | "cancelled";
  paidAmount: DecimalLike | null;
  paidOn: Date | null;
  method: "bank" | "cash" | null;
  expenseId: string | null;
  incomeId: string | null;
  rejected: string[] | null;
}): Occurrence {
  return {
    id: row.id,
    recurringId: row.recurringId,
    period: row.period,
    dueDate: toDateString(row.dueDate),
    amount: toNumber(row.amount),
    status: row.status,
    ...(row.paidAmount !== null ? { paidAmount: toNumber(row.paidAmount) } : {}),
    ...(row.paidOn ? { paidOn: toDateString(row.paidOn) } : {}),
    ...(row.method ? { method: row.method } : {}),
    ...(row.expenseId ? { expenseId: row.expenseId } : {}),
    ...(row.incomeId ? { incomeId: row.incomeId } : {}),
    rejected: row.rejected ?? [],
  };
}

export function serializeTontine(row: {
  id: string;
  name: string;
  contribution: DecimalLike;
  frequency: "weekly" | "monthly";
  startDate: Date;
  participants: unknown;
  myTurn: number;
  repeat: boolean;
  paidRounds: number[];
  received: boolean;
  receivedCycles: number[];
}): Tontine {
  return {
    id: row.id,
    name: row.name,
    contribution: toNumber(row.contribution),
    frequency: row.frequency,
    startDate: toDateString(row.startDate),
    // Validated by zod when written (app/actions/tontines.ts).
    participants: Array.isArray(row.participants) ? row.participants.map(String) : [],
    myTurn: row.myTurn,
    repeat: row.repeat,
    paidRounds: [...row.paidRounds].sort((a, b) => a - b),
    // `received` is the pot of cycle 1 (data from before cycles existed).
    receivedCycles: [...new Set([...row.receivedCycles, ...(row.received ? [1] : [])])].sort((a, b) => a - b),
  };
}
