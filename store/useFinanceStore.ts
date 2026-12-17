import { create } from "zustand";
import type {
  Income,
  Expense,
  SavingsGoal,
  UserPrefs,
  Category,
  ImportProfile,
  CategoryRule,
  TransferLink,
  BankAccount,
  Recurring,
  Tontine,
  CoupleState,
  Occurrence,
  ConversionState,
  ForecastHide,
} from "@/types";
import { DEFAULT_PREFS } from "@/lib/seed";

// ─────────────────────────────────────────────────────────────────────────────
// Finance store (step 6.3) — CLIENT-SIDE CACHE ONLY.
//
// The source of truth is Postgres (per user). The persist middleware and the
// localStorage key "myfinance" are gone: this store is a plain in-memory cache
// hydrated from the server on mount (see components/providers/store-hydrator)
// and kept in sync by the mutators below, which the pages call AFTER a Server
// Action has persisted the change to the database. No component reads/writes
// localStorage directly — that convention now points at the server.
//
// `hydrated` lets pages render skeletons until the server data has landed.
// ─────────────────────────────────────────────────────────────────────────────

export type FinanceSnapshot = {
  incomes: Income[];
  expenses: Expense[];
  savingsGoals: SavingsGoal[];
  incomeCategories: Category[];
  expenseCategories: Category[];
  importProfiles: ImportProfile[];
  categoryRules: CategoryRule[];
  transfers: TransferLink[];
  bankAccounts: BankAccount[];
  recurrings: Recurring[];
  tontines: Tontine[];
  /** Phase 5: scheduled payments, and the "À payer" conversion that can still be undone. */
  occurrences: Occurrence[];
  conversion: ConversionState;
  /** Phase 5.2: forecast items hidden until the 1st of their month. */
  forecastHides: ForecastHide[];
  couple: CoupleState;
  prefs: UserPrefs;
};

// Lists of id-bearing items that support generic remove / re-insert (used by
// undoable deletions: remove now, put back at the same place on "Undo").
export type ListKey =
  | "incomes"
  | "expenses"
  | "savingsGoals"
  | "incomeCategories"
  | "expenseCategories"
  | "importProfiles"
  | "categoryRules"
  | "bankAccounts"
  | "recurrings"
  | "tontines";

export type ListItem<K extends ListKey> = FinanceSnapshot[K][number];

type FinanceStore = FinanceSnapshot & {
  hydrated: boolean;

  // Replace the whole cache with server data (idempotent).
  hydrate: (data: FinanceSnapshot) => void;

  // Income cache mutators (objects already carry the server-generated id).
  addIncome: (income: Income) => void;
  updateIncome: (id: string, updates: Partial<Omit<Income, "id">>) => void;
  deleteIncome: (id: string) => void;

  // Expense cache mutators
  addExpense: (expense: Expense) => void;
  updateExpense: (id: string, updates: Partial<Omit<Expense, "id">>) => void;
  deleteExpense: (id: string) => void;

  // Savings goal cache mutators
  addGoal: (goal: SavingsGoal) => void;
  updateGoal: (id: string, updates: Partial<Omit<SavingsGoal, "id">>) => void;
  deleteGoal: (id: string) => void;

  // Category cache mutators
  addCategory: (category: Category) => void;
  deleteCategory: (id: string) => void;

  // Import-profile cache mutators (server persists; mirror locally)
  upsertImportProfile: (profile: ImportProfile) => void;
  deleteImportProfile: (id: string) => void;

  // Set the category of many incomes / expenses at once (bulk edit + undo).
  patchCategories: (key: "incomes" | "expenses", categories: Record<string, string>) => void;

  // Categorisation rules (server persists; mirror locally)
  upsertRule: (rule: CategoryRule) => void;

  // Transfer decisions: record one (confirmed legs get transferId, so they
  // leave every total) or forget one (legs count again).
  addTransfer: (link: TransferLink) => void;
  removeTransfer: (id: string) => void;

  // Bank accounts and recurring decisions (phase 3): insert or replace by id.
  upsertAccount: (account: BankAccount) => void;
  upsertRecurring: (recurring: Recurring) => void;
  // Move transactions to an account (undefined = main account).
  patchAccounts: (key: "incomes" | "expenses", accounts: Record<string, string | undefined>) => void;
  // Set a category's monthly budget (undefined = none).
  setCategoryBudget: (id: string, budget: number | undefined) => void;

  // Phase 4: tontines (insert or replace by id) and the couple-space state.
  upsertTontine: (tontine: Tontine) => void;
  setCouple: (couple: CoupleState) => void;

  // Prefs cache (server persists; this only reflects the change locally)
  updatePrefs: (updates: Partial<UserPrefs>) => void;

  // Generic list helpers for undoable deletions.
  removeItems: (key: ListKey, ids: string[]) => void;
  /** Put items back at their former positions (entries sorted by index). */
  reinsertItems: <K extends ListKey>(key: K, entries: { item: ListItem<K>; index: number }[]) => void;
};

export const useFinanceStore = create<FinanceStore>()((set) => ({
  incomes: [],
  expenses: [],
  savingsGoals: [],
  incomeCategories: [],
  expenseCategories: [],
  importProfiles: [],
  categoryRules: [],
  transfers: [],
  bankAccounts: [],
  recurrings: [],
  tontines: [],
  occurrences: [],
  conversion: null,
  forecastHides: [],
  couple: { link: null, received: [] },
  prefs: DEFAULT_PREFS,
  hydrated: false,

  hydrate: (data) => set({ ...data, hydrated: true }),

  addIncome: (income) =>
    set((s) => ({ incomes: [income, ...s.incomes] })),
  updateIncome: (id, updates) =>
    set((s) => ({
      incomes: s.incomes.map((i) => (i.id === id ? { ...i, ...updates } : i)),
    })),
  deleteIncome: (id) =>
    set((s) => ({ incomes: s.incomes.filter((i) => i.id !== id) })),

  addExpense: (expense) =>
    set((s) => ({ expenses: [expense, ...s.expenses] })),
  updateExpense: (id, updates) =>
    set((s) => ({
      expenses: s.expenses.map((e) => (e.id === id ? { ...e, ...updates } : e)),
    })),
  deleteExpense: (id) =>
    set((s) => ({ expenses: s.expenses.filter((e) => e.id !== id) })),

  addGoal: (goal) =>
    set((s) => ({ savingsGoals: [goal, ...s.savingsGoals] })),
  updateGoal: (id, updates) =>
    set((s) => ({
      savingsGoals: s.savingsGoals.map((g) =>
        g.id === id ? { ...g, ...updates } : g
      ),
    })),
  deleteGoal: (id) =>
    set((s) => ({ savingsGoals: s.savingsGoals.filter((g) => g.id !== id) })),

  addCategory: (category) =>
    set((s) =>
      category.type === "income"
        ? { incomeCategories: [...s.incomeCategories, category] }
        : { expenseCategories: [...s.expenseCategories, category] }
    ),
  deleteCategory: (id) =>
    set((s) => ({
      incomeCategories: s.incomeCategories.filter((c) => c.id !== id),
      expenseCategories: s.expenseCategories.filter((c) => c.id !== id),
    })),

  upsertImportProfile: (profile) =>
    set((s) => {
      const exists = s.importProfiles.some((p) => p.id === profile.id);
      return {
        importProfiles: exists
          ? s.importProfiles.map((p) => (p.id === profile.id ? profile : p))
          : [...s.importProfiles, profile],
      };
    }),
  deleteImportProfile: (id) =>
    set((s) => ({
      importProfiles: s.importProfiles.filter((p) => p.id !== id),
    })),

  patchCategories: (key, categories) =>
    set((s) => {
      const patch = <T extends { id: string; category: string }>(list: T[]): T[] =>
        list.map((x) =>
          Object.prototype.hasOwnProperty.call(categories, x.id) ? { ...x, category: categories[x.id] } : x,
        );
      return key === "incomes" ? { incomes: patch(s.incomes) } : { expenses: patch(s.expenses) };
    }),

  upsertRule: (rule) =>
    set((s) => {
      const others = s.categoryRules.filter(
        (r) => r.id !== rule.id && !(r.type === rule.type && r.keyword === rule.keyword),
      );
      return {
        categoryRules: [...others, rule].sort((a, b) => a.keyword.localeCompare(b.keyword)),
      };
    }),

  addTransfer: (link) =>
    set((s) => {
      const confirmed = link.status === "confirmed";
      return {
        transfers: [...s.transfers.filter((t) => t.id !== link.id), link],
        expenses: confirmed
          ? s.expenses.map((e) => (e.id === link.expenseId ? { ...e, transferId: link.id } : e))
          : s.expenses,
        incomes: confirmed
          ? s.incomes.map((i) => (i.id === link.incomeId ? { ...i, transferId: link.id } : i))
          : s.incomes,
      };
    }),

  removeTransfer: (id) =>
    set((s) => {
      const strip = <T extends { transferId?: string }>(x: T): T => {
        if (x.transferId !== id) return x;
        const copy = { ...x };
        delete copy.transferId;
        return copy;
      };
      return {
        transfers: s.transfers.filter((t) => t.id !== id),
        expenses: s.expenses.map(strip),
        incomes: s.incomes.map(strip),
      };
    }),

  upsertAccount: (account) =>
    set((s) => {
      const others = s.bankAccounts.filter((a) => a.id !== account.id);
      return {
        bankAccounts: [...others, account].sort(
          (a, b) => Number(b.isMain) - Number(a.isMain) || a.name.localeCompare(b.name),
        ),
      };
    }),
  upsertRecurring: (recurring) =>
    set((s) => ({
      recurrings: [
        ...s.recurrings.filter(
          (r) => r.id !== recurring.id && !(r.type === recurring.type && r.signature === recurring.signature),
        ),
        recurring,
      ],
    })),
  patchAccounts: (key, accounts) =>
    set((s) => {
      const patch = <T extends { id: string; accountId?: string }>(list: T[]): T[] =>
        list.map((x) => {
          if (!Object.prototype.hasOwnProperty.call(accounts, x.id)) return x;
          const copy = { ...x };
          if (accounts[x.id]) copy.accountId = accounts[x.id];
          else delete copy.accountId;
          return copy;
        });
      return key === "incomes" ? { incomes: patch(s.incomes) } : { expenses: patch(s.expenses) };
    }),
  setCategoryBudget: (id, budget) =>
    set((s) => ({
      expenseCategories: s.expenseCategories.map((c) => {
        if (c.id !== id) return c;
        const copy = { ...c };
        if (budget !== undefined) copy.monthlyBudget = budget;
        else delete copy.monthlyBudget;
        return copy;
      }),
    })),

  upsertTontine: (tontine) =>
    set((s) => ({
      tontines: s.tontines.some((t) => t.id === tontine.id)
        ? s.tontines.map((t) => (t.id === tontine.id ? tontine : t))
        : [...s.tontines, tontine],
    })),
  setCouple: (couple) => set({ couple }),

  updatePrefs: (updates) =>
    set((s) => ({ prefs: { ...s.prefs, ...updates } })),

  removeItems: (key, ids) =>
    set((s) => {
      const drop = new Set(ids);
      return { [key]: (s[key] as { id: string }[]).filter((x) => !drop.has(x.id)) } as Partial<FinanceSnapshot>;
    }),
  reinsertItems: (key, entries) =>
    set((s) => {
      const list = [...(s[key] as { id: string }[])];
      for (const { item, index } of [...entries].sort((a, b) => a.index - b.index)) {
        if (list.some((x) => x.id === (item as { id: string }).id)) continue;
        list.splice(Math.min(index, list.length), 0, item as { id: string });
      }
      return { [key]: list } as Partial<FinanceSnapshot>;
    }),
}));
