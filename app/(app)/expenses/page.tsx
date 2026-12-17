"use client";

import { useCallback, useMemo, useState } from "react";
import { TrendingDown, Calendar, Wallet, Percent, Plus, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useFinanceStore } from "@/store/useFinanceStore";
import {
  createExpense as createExpenseAction,
  updateExpense as updateExpenseAction,
} from "@/app/actions/expenses";
import { totalExpenses, thisMonthExpenses } from "@/lib/selectors";
import { useFormat } from "@/hooks/use-format";
import { budgetUsage, type BudgetStatus } from "@/lib/budget";
import { useCategoryLabel } from "@/hooks/use-category-label";
import { PageHeader } from "@/components/shared/page-header";
import { PageLoading } from "@/components/shared/page-loading";
import { StatCard } from "@/components/shared/stat-card";
import { DataTable, type TableColumn } from "@/components/shared/data-table";
import { AddEditDialog } from "@/components/shared/add-edit-dialog";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useUndoableDelete } from "@/hooks/use-undoable-delete";
import { learnFromCorrections } from "@/app/actions/rules";
import { bulkDelete } from "@/app/actions/bulk";
import { BulkActions } from "@/components/shared/bulk-actions";
import { AccountSelect } from "@/components/shared/account-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import type { Expense, ExpenseCategoryName } from "@/types";

// Budget indicator: colour AND text for each threshold (see lib/budget.ts).
const BUDGET_ICON: Record<BudgetStatus, string> = {
  ok: "bg-income/10 text-income",
  warning: "bg-brand-gold/15 text-brand-gold",
  over: "bg-expense/10 text-expense",
  none: "bg-muted text-muted-foreground",
};
const BUDGET_BADGE: Record<BudgetStatus, "positive" | "warning" | "negative" | "neutral"> = {
  ok: "positive",
  warning: "warning",
  over: "negative",
  none: "neutral",
};
const BUDGET_TEXT: Record<BudgetStatus, string> = {
  ok: "onTrack",
  warning: "budgetWarning",
  over: "overBudget",
  none: "noBudget",
};

const deleteExpensesOnServer = (ids: string[]) => bulkDelete("expense", ids);

function emptyForm(): Omit<Expense, "id"> {
  return { date: "", description: "", category: "", amount: 0, status: "Paid" };
}

export default function ExpensesPage() {
  const coupleLinked = useFinanceStore((s) => s.couple.link?.status === "accepted");
  const expenses = useFinanceStore((s) => s.expenses);
  const expenseCategories = useFinanceStore((s) => s.expenseCategories);
  const prefs = useFinanceStore((s) => s.prefs);
  const hydrated = useFinanceStore((s) => s.hydrated);
  const addExpense = useFinanceStore((s) => s.addExpense);
  const updateExpenseCache = useFinanceStore((s) => s.updateExpense);
  const monthlyBudget = prefs.monthlyBudget;
  const t  = useTranslations("expenses");
  const tc = useTranslations("common");
  const fmt = useFormat();
  const catLabel = useCategoryLabel();

  const totalExp   = useMemo(() => totalExpenses(expenses), [expenses]);
  const thisMonth  = useMemo(() => thisMonthExpenses(expenses), [expenses]);
  const budget = budgetUsage(thisMonth, monthlyBudget);

  const [search, setSearch]         = useState("");
  const [filterDate, setFilterDate] = useState("");

  const filtered = useMemo(() => {
    let list = [...expenses].sort((a, b) => b.date.localeCompare(a.date));
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(
        (e) =>
          e.description.toLowerCase().includes(q) ||
          e.category.toLowerCase().includes(q) ||
          catLabel(e.category).toLowerCase().includes(q),
      );
    }
    if (filterDate) {
      list = list.filter((e) => e.date.startsWith(filterDate));
    }
    return list;
  }, [expenses, search, filterDate, catLabel]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing]       = useState<Expense | null>(null);
  const [form, setForm]             = useState<Omit<Expense, "id">>(emptyForm());
  const [isSaving, setIsSaving]     = useState(false);
  const [error, setError]           = useState(false);

  const fallbackCategory = expenseCategories[0]?.name ?? "Other";

  function openAdd() {
    setEditing(null);
    setError(false);
    setForm({ ...emptyForm(), category: fallbackCategory });
    setDialogOpen(true);
  }

  const openEdit = useCallback((row: Expense) => {
    setEditing(row);
    setError(false);
    setForm({ date: row.date, description: row.description, category: row.category, amount: row.amount, status: row.status , accountId: row.accountId ?? "", sharedPercent: row.sharedPercent });
    setDialogOpen(true);
  }, [setEditing, setError, setForm, setDialogOpen]);

  const upsertRule = useFinanceStore((s) => s.upsertRule);
  function learnCategory(label: string, category: string) {
    learnFromCorrections([{ label, type: "expense", category }])
      .then((rules) => rules.forEach(upsertRule))
      .catch(() => {
        // best effort: the transaction itself is saved
      });
  }

  async function handleSave() {
    if (!form.date || !form.description || !form.amount) return;
    setIsSaving(true);
    setError(false);
    const payload = {
      date: form.date,
      description: form.description,
      category: form.category || fallbackCategory,
      amount: form.amount,
      status: form.status,
      // Only sent when the user can choose (undefined = unchanged).
      accountId: useFinanceStore.getState().bankAccounts.length > 1 ? form.accountId || null : undefined,
      // Phase 4: shared charge, only offered once the couple space is set up.
      sharedPercent: coupleLinked ? (form.sharedPercent ?? null) : undefined,
    };
    try {
      if (editing) {
        const updated = await updateExpenseAction(editing.id, payload);
        updateExpenseCache(editing.id, { ...updated, accountId: updated.accountId, sharedPercent: updated.sharedPercent });
        // Learn from the correction: next time this label gets this category.
        if (updated.category !== editing.category) learnCategory(updated.description, updated.category);
      } else {
        const created = await createExpenseAction(payload);
        addExpense(created);
      }
      setDialogOpen(false);
    } catch {
      setError(true);
    } finally {
      setIsSaving(false);
    }
  }

  // Delete = confirm, then remove with a few seconds to undo (UndoProvider).
  const [toDelete, setToDelete] = useState<Expense | null>(null);
  const deleteExpenses = useUndoableDelete("expenses", deleteExpensesOnServer);

  function confirmDelete() {
    if (!toDelete) return;
    deleteExpenses([toDelete], tc("deletedToast", { label: toDelete.description }));
  }

  // Bulk selection (ids). Stable callbacks keep table rows memoised.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const toggleSelect = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const selectPage = useCallback((ids: string[], select: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (select) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }, []);
  const clearSelection = useCallback(() => setSelected(new Set()), []);

  // Stable columns + handlers let the table skip re-rendering unchanged rows.
  const columns = useMemo<TableColumn<Expense>[]>(() => [
    {
      id: "date",
      header: t("colDate"),
      cell: (row) => <span className="text-muted-foreground">{fmt.date(row.date)}</span>,
    },
    {
      id: "description",
      header: t("colDescription"),
      truncate: true,
      title: (row) => row.description,
      cell: (row) => (
        <>
          <span className="font-medium text-foreground">{row.description}</span>
          {row.transferId && (
            <Badge className="ml-2 border-0 bg-primary/10 text-primary text-[10px]" title={tc("internalTransferHint")}>
              {tc("internalTransfer")}
            </Badge>
          )}
        </>
      ),
    },
    {
      id: "category",
      header: t("colCategory"),
      cell: (row) => (
        <Badge className="text-xs font-medium border-0 bg-muted text-muted-foreground">
          {catLabel(row.category)}
        </Badge>
      ),
    },
    {
      id: "amount",
      header: t("colAmount"),
      headerClassName: "text-right",
      className: "text-right",
      cell: (row) => (
        <span className="font-semibold text-expense">{fmt.signedMoney(row.amount, "-")}</span>
      ),
    },
    {
      id: "status",
      header: t("colStatus"),
      cell: (row) => (
        <Badge
          className={`text-xs font-medium border-0 ${
            row.status === "Paid"
              ? "bg-income/10 text-income"
              : "bg-brand-gold/10 text-brand-gold"
          }`}
        >
          {row.status === "Paid" ? tc("paid") : tc("pending")}
        </Badge>
      ),
    },
  ], [t, tc, fmt, catLabel]);

  if (!hydrated) return <PageLoading />;

  return (
    <>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <Button size="sm" variant="destructive" className="gap-1.5 cursor-pointer" onClick={openAdd}>
            <Plus className="h-4 w-4" />
            {t("addExpense")}
          </Button>
        }
      />

      {/* Stat cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard
          label={t("totalExpenses")}
          value={fmt.money(totalExp)}
          icon={TrendingDown}
          iconClassName="bg-expense/10 text-expense"
        />
        <StatCard
          label={t("thisMonth")}
          value={fmt.money(thisMonth)}
          icon={Calendar}
          iconClassName="bg-muted text-muted-foreground"
        />
        <StatCard
          label={t("monthlyBudget")}
          value={fmt.money(monthlyBudget)}
          icon={Wallet}
          iconClassName="bg-muted text-muted-foreground"
        />
        <StatCard
          label={t("budgetUsed")}
          value={fmt.percent(budget.percent)}
          icon={Percent}
          iconClassName={BUDGET_ICON[budget.status]}
          badge={{
            text: t(BUDGET_TEXT[budget.status], { percent: fmt.percent(budget.percent, 0) }),
            variant: BUDGET_BADGE[budget.status],
          }}
        />
      </div>

      {/* Search + filter */}
      <div className="flex flex-col sm:flex-row gap-3 mb-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground pointer-events-none" />
          <Input
            placeholder={t("searchPlaceholder")}
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <Input
          type="month"
          className="sm:w-45"
          value={filterDate}
          onChange={(e) => setFilterDate(e.target.value)}
        />
      </div>

      {/* Table */}
      <BulkActions type="expense" selected={selected} categories={expenseCategories} onClear={clearSelection} />
      <DataTable
        key={`${search}|${filterDate}`}
        columns={columns}
        data={filtered}
        keyExtractor={(r) => r.id}
        onEdit={openEdit}
        onDelete={setToDelete}
        emptyText={t("noRecords")}
        selectedIds={selected}
        onToggleSelect={toggleSelect}
        onSelectPage={selectPage}
      />

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title={t("deleteTitle")}
        onConfirm={confirmDelete}
      >
        {toDelete && (
          <p>
            <span className="font-medium">{toDelete.description}</span>
            {" · "}
            {fmt.date(toDelete.date)}
            {" · "}
            {fmt.signedMoney(toDelete.amount, "-")}
          </p>
        )}
      </ConfirmDialog>

      {/* Add / Edit Dialog */}
      <AddEditDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={editing ? t("editTitle") : t("addTitle")}
        description={editing ? t("editDesc") : t("addDesc")}
        onSave={handleSave}
        saveLabel={editing ? tc("saveChanges") : t("addExpense")}
        isSaving={isSaving}
      >
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{tc("date")}</label>
              <Input type="date" value={form.date}
                onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{tc("amount")}</label>
              <Input type="number" placeholder="0.00" value={form.amount || ""}
                onChange={(e) => setForm((f) => ({ ...f, amount: parseFloat(e.target.value) || 0 }))} />
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">{tc("description")}</label>
            <Input placeholder={t("descriptionPlaceholder")} value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{tc("category")}</label>
              <select
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer"
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as ExpenseCategoryName }))}
              >
                {expenseCategories.map((c) => <option key={c.id} value={c.name}>{catLabel(c.name)}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{tc("status")}</label>
              <select
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer"
                value={form.status}
                onChange={(e) => setForm((f) => ({ ...f, status: e.target.value as "Paid" | "Pending" }))}
              >
                <option value="Paid">{tc("paid")}</option>
                <option value="Pending">{tc("pending")}</option>
              </select>
            </div>
          </div>
          {coupleLinked && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  className="h-4 w-4 cursor-pointer accent-primary"
                  checked={form.sharedPercent != null}
                  onChange={(e) => setForm((f) => ({ ...f, sharedPercent: e.target.checked ? 50 : undefined }))}
                />
                {tc("sharedCharge")}
              </label>
              {form.sharedPercent != null && (
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  {tc("myShare")}
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    className="h-8 w-20"
                    value={form.sharedPercent}
                    onChange={(e) => setForm((f) => ({ ...f, sharedPercent: Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0))) }))}
                  />
                  %
                </label>
              )}
            </div>
          )}
          <AccountSelect value={form.accountId ?? ""} onChange={(v) => setForm((f) => ({ ...f, accountId: v }))} />
          {error && <p className="text-sm text-destructive">{tc("errorGeneric")}</p>}
        </div>
      </AddEditDialog>
    </>
  );
}
