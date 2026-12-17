import type { ElementType } from "react";

export type Language = "en" | "fr" | "es" | "it" | "zh" | "ja" | "hi" | "sw" | "ki" ;
export type Currency = "USD" | "EUR" | "GBP" | "JPY" | "CNY" | "INR" | "KES" | "UGX" | "TZS" | "RWF" | "BIF" | "SSP" | "GHS" | "XAF" | "XOF" | "XPF";

// Category names. The listed values are the per-user defaults (seeded at
// sign-up); `(string & {})` keeps autocompletion for them while allowing any
// user-created category name. This is why selectors.ts compiles untouched even
// though categories are now user-defined strings loaded from the database.
export type IncomeCategoryName =
  | "Salary"
  | "Freelance"
  | "Investment"
  | "Bonus"
  | "Other"
  | (string & {});

export type ExpenseCategoryName =
  | "Housing"
  | "Food & Dining"
  | "Transport"
  | "Utilities"
  | "Entertainment"
  | "Healthcare"
  | "Shopping"
  | "Other"
  | (string & {});

// A user-owned category row (income or expense), loaded from the database.
export type CategoryKind = "income" | "expense";

export type Category = {
  id: string;
  name: string;
  icon: string; // lucide icon name (string, serialisable)
  type: CategoryKind;
  isDefault: boolean;
  /** Optional monthly budget (expense categories, phase 3). */
  monthlyBudget?: number;
};

export type Income = {
  id: string;
  date: string; // "YYYY-MM-DD"
  source: string;
  category: IncomeCategoryName;
  amount: number;
  notes?: string;
  /** Bank account (phase 3). Absent = the main account. */
  accountId?: string;
  /** Set when this income is one leg of a CONFIRMED internal transfer: it is
   *  listed but left out of every total. */
  transferId?: string;
};

export type Expense = {
  id: string;
  date: string; // "YYYY-MM-DD"
  description: string;
  category: ExpenseCategoryName;
  amount: number;
  status: "Paid" | "Pending";
  /** Shared charge (phase 4): the owner's share in percent; absent = not shared. */
  sharedPercent?: number;
  /** Bank account (phase 3). Absent = the main account. */
  accountId?: string;
  /** Set when this expense is one leg of a CONFIRMED internal transfer. */
  transferId?: string;
};

// A user categorisation rule (keyword → category). See lib/categorize.ts.
export type CategoryRule = {
  id: string;
  type: "income" | "expense";
  keyword: string;
  category: string;
};

// A decision about an expense/income pair: confirmed internal transfer, or
// dismissed (never proposed again).
export type TransferLink = {
  id: string;
  expenseId: string;
  incomeId: string;
  status: "confirmed" | "dismissed";
};

// Phase 3: a bank account. `balance` is what the user read on their bank at
// the end of `balanceDate`; the current balance adds later transactions.
export type BankAccount = {
  id: string;
  name: string;
  isMain: boolean;
  balance: number;
  balanceDate: string; // "YYYY-MM-DD"
};

// Phase 3: a recurring payment or income, confirmed or dismissed by the user.
export type RecurringFrequency = "weekly" | "monthly";

export type Recurring = {
  id: string;
  type: "income" | "expense";
  signature: string;
  label: string;
  category: string;
  amount: number;
  frequency: RecurringFrequency;
  lastDate: string; // "YYYY-MM-DD"
  status: "confirmed" | "dismissed";
  /** Phase 5: usual day of the month (1–31); absent = the day of lastDate. */
  dayOfMonth?: number;
  /** Words looked for in the bank label; empty = the signature. */
  keywords: string[];
  /** Any amount is accepted when matching (the last one paid becomes the estimate). */
  variableAmount: boolean;
  paused: boolean;
  /** Last day a payment is expected. */
  endDate?: string;
  /** Bank account. Absent = the main account. */
  accountId?: string;
};

// Phase 5: one expected payment (or income) of a recurring series for one
// period. "Late" is derived: a due occurrence whose date is past.
export type Occurrence = {
  id: string;
  recurringId: string;
  period: string; // "YYYY-MM" (monthly) or the due date (weekly)
  dueDate: string;
  amount: number; // expected
  status: "due" | "paid" | "cancelled";
  paidAmount?: number;
  paidOn?: string;
  method?: "bank" | "cash";
  /** The imported operation that settled it. */
  expenseId?: string;
  incomeId?: string;
  /** Operations the user said are not this payment. */
  rejected: string[];
};

// Phase 5: the conversion of the old "À payer - …" pending expenses, while it
// can still be undone.
export type ConversionState = { id: string; createdAt: string; expenses: number; charges: number; occurrences: number } | null;

export type SavingsGoal = {
  id: string;
  name: string;
  icon: string; // lucide icon name (string, serialisable)
  saved: number;
  target: number;
  targetDate: string; // "YYYY-MM-DD"
  /** Visible to the partner in the couple space (phase 4). */
  shared?: boolean;
};

// Phase 4: a rotating tontine (see lib/tontine.ts).
export type Tontine = {
  id: string;
  name: string;
  contribution: number;
  frequency: RecurringFrequency;
  startDate: string; // "YYYY-MM-DD", date of round 1
  participants: string[]; // turn order
  myTurn: number; // 1-based position in which the user receives the pot
  /** Starts over in the same order after the last round. */
  repeat: boolean;
  paidRounds: number[]; // round numbers, continuous across cycles (round N+1 = cycle 2, position 1)
  receivedCycles: number[]; // cycles in which the user received their pot
};

// Phase 4: what one person shares in the couple space. Nothing by default.
export type CoupleShares = {
  charges: boolean; // expenses marked as shared charges
  accountIds: string[]; // whole bank accounts (balance and operations)
  budget: boolean; // the common budget (shown when both share it)
  goals: boolean; // savings goals marked as shared
};

// Phase 4: the user's side of the couple space, as loaded with their data.
export type CoupleState = {
  /** Accepted link or invitation sent by the user. */
  link: {
    id: string;
    role: "inviter" | "invitee";
    status: "pending" | "accepted";
    inviteeEmail?: string; // only for the inviter
    partnerName?: string; // once accepted
    myShares: CoupleShares;
    commonBudget?: number;
  } | null;
  /** Invitations received and not answered yet. */
  received: { id: string; inviterName: string; inviterShares: CoupleShares }[];
};

// Agrégats calculés par selectors.ts — jamais stockés dans le store
export type IncomeCategory = {
  id: string;
  name: IncomeCategoryName;
  icon: string;
  total: number;
  recordCount: number;
};

export type ExpenseCategory = {
  id: string;
  name: ExpenseCategoryName;
  icon: string;
  total: number;
  recordCount: number;
};

export type UserPrefs = {
  currency: Currency;
  language: Language;
  theme: "light" | "dark" | "system";
  logoUrl?: string;
  avatarUrl?: string;
  displayName: string;
  monthlyBudget: number;
  /** Phase 5.2: the forecast always hides next month (shown on demand). */
  hideNextMonth?: boolean;
};

/** Phase 5.2: an item (or, with key "", a whole month) hidden from the forecast until the 1st of `month`. */
export type ForecastHide = { month: string; key: string };

// ─────────────────────────────────────────────────────────────────────────────
// Generic bank-statement import (no per-bank rules).
//
// `ImportMapping` is the user-defined, reusable configuration that drives the
// import engine: which columns are date/amount/label/category, whether amounts
// live in one signed column or split debit/credit columns, and the date & number
// formats. Columns are referenced BY HEADER NAME (not position) so a saved
// profile still resolves correctly when a later file's columns shift order.
// ─────────────────────────────────────────────────────────────────────────────

// Day/Month/Year ordering for textual dates. Excel/serial dates are detected
// automatically and bypass this; "auto" lets the engine pick from the samples.
export type DateFormatId = "auto" | "DMY" | "MDY" | "YMD";

export type DecimalSeparator = "," | ".";
export type ThousandsSeparator = "," | "." | " " | "'" | "none";

// "single": one signed amount column (one sign means expense, the other income).
// "split":  separate debit and credit columns.
export type AmountMode = "single" | "split";

export type ImportMapping = {
  amountMode: AmountMode;
  dateColumn: string | null;
  // single mode
  amountColumn: string | null;
  expenseSign: "negative" | "positive"; // which sign of the signed column is an expense
  // split mode
  debitColumn: string | null;
  creditColumn: string | null;
  // label (one or more columns concatenated) + optional category column
  descriptionColumns: string[];
  categoryColumn: string | null;
  // optional, editable: text removed from every label (case-insensitive) to
  // strip noisy prefixes/markers, e.g. "CARTE 12/03" or "PAIEMENT CB".
  labelCleanup: string;
  // formats (auto-detected, user-adjustable)
  dateFormat: DateFormatId;
  decimalSeparator: DecimalSeparator;
  thousandsSeparator: ThousandsSeparator;
};

// A reusable, user-named mapping (one row in ImportProfile, scoped to the user).
export type ImportProfile = {
  id: string;
  name: string;
  config: ImportMapping;
};

export type MonthlyBreakdown = {
  month: string;    // "2025-10" — period key, formatted for display by useFormat
  yearMonth: string; // "2025-10" — clé de tri
  income: number;
  expenses: number;
  netSavings: number;
  savingsRate: number;
  status: "Positive" | "Negative";
};

export type ChartDataPoint = {
  month: string; // period key: "YYYY-MM" or "YYYY"
  income: number;
  expenses: number;
};

// Navigation
export type NavItem = {
  title: string;
  href: string;
  icon: ElementType;
};

export type NavSection = {
  label: string;
  items: NavItem[];
};
