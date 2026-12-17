"use client";

import { useCallback, useMemo, useState } from "react";
import { TrendingUp, Calendar, Hash, BarChart2, Plus, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useFinanceStore } from "@/store/useFinanceStore";
import {
  createIncome as createIncomeAction,
  updateIncome as updateIncomeAction,
} from "@/app/actions/incomes";
import { totalIncome, thisMonthIncome, monthlyAvg } from "@/lib/selectors";
import { useFormat } from "@/hooks/use-format";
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
import type { Income, IncomeCategoryName } from "@/types";

const CATEGORY_COLORS: Record<string, string> = {
  Salary:     "bg-income/10 text-income",
  Freelance:  "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400",
  Investment: "bg-brand-gold/10 text-brand-gold",
  Bonus:      "bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-400",
  Other:      "bg-muted text-muted-foreground",
};

const deleteIncomesOnServer = (ids: string[]) => bulkDelete("income", ids);

function emptyForm(): Omit<Income, "id"> {
  return { date: "", source: "", category: "", amount: 0, notes: "" };
}

export default function IncomePage() {
  const incomes = useFinanceStore((s) => s.incomes);
  const incomeCategories = useFinanceStore((s) => s.incomeCategories);
  const hydrated = useFinanceStore((s) => s.hydrated);
  const addIncome = useFinanceStore((s) => s.addIncome);
  const updateIncomeCache = useFinanceStore((s) => s.updateIncome);
  const t  = useTranslations("income");
  const tc = useTranslations("common");
  const fmt = useFormat();
  const catLabel = useCategoryLabel();

  const totalInc    = useMemo(() => totalIncome(incomes), [incomes]);
  const thisMonth   = useMemo(() => thisMonthIncome(incomes), [incomes]);
  const avgData     = useMemo(() => monthlyAvg(incomes, []), [incomes]);
  const recordCount = incomes.length;

  const [search, setSearch]         = useState("");
  const [filterDate, setFilterDate] = useState("");

  const filtered = useMemo(() => {
    let list = [...incomes].sort((a, b) => b.date.localeCompare(a.date));
    if (search) {
      const q = search.toLowerCase();
      list = list.filter(
        (i) =>
          i.source.toLowerCase().includes(q) ||
          i.category.toLowerCase().includes(q) ||
          catLabel(i.category).toLowerCase().includes(q) ||
          (i.notes ?? "").toLowerCase().includes(q),
      );
    }
    if (filterDate) {
      list = list.filter((i) => i.date.startsWith(filterDate));
    }
    return list;
  }, [incomes, search, filterDate, catLabel]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing]       = useState<Income | null>(null);
  const [form, setForm]             = useState<Omit<Income, "id">>(emptyForm());
  const [isSaving, setIsSaving]     = useState(false);
  const [error, setError]           = useState(false);

  const fallbackCategory = incomeCategories[0]?.name ?? "Other";

  function openAdd() {
    setEditing(null);
    setError(false);
    setForm({ ...emptyForm(), category: fallbackCategory });
    setDialogOpen(true);
  }

  const openEdit = useCallback((row: Income) => {
    setEditing(row);
    setError(false);
    setForm({ date: row.date, source: row.source, category: row.category, amount: row.amount, notes: row.notes ?? "" , accountId: row.accountId ?? "" });
    setDialogOpen(true);
  }, [setEditing, setError, setForm, setDialogOpen]);

  const upsertRule = useFinanceStore((s) => s.upsertRule);
  function learnCategory(label: string, category: string) {
    learnFromCorrections([{ label, type: "income", category }])
      .then((rules) => rules.forEach(upsertRule))
      .catch(() => {
        // best effort: the transaction itself is saved
      });
  }

  async function handleSave() {
    if (!form.date || !form.source || !form.amount) return;
    setIsSaving(true);
    setError(false);
    const payload = {
      date: form.date,
      source: form.source,
      category: form.category || fallbackCategory,
      amount: form.amount,
      notes: form.notes || null,
      // Only sent when the user can choose (undefined = unchanged).
      accountId: useFinanceStore.getState().bankAccounts.length > 1 ? form.accountId || null : undefined,
    };
    try {
      if (editing) {
        const updated = await updateIncomeAction(editing.id, payload);
        updateIncomeCache(editing.id, { ...updated, accountId: updated.accountId });
        // Learn from the correction: next time this label gets this category.
        if (updated.category !== editing.category) learnCategory(updated.source, updated.category);
      } else {
        const created = await createIncomeAction(payload);
        addIncome(created);
      }
      setDialogOpen(false);
    } catch {
      setError(true);
    } finally {
      setIsSaving(false);
    }
  }

  // Delete = confirm, then remove with a few seconds to undo (UndoProvider).
  const [toDelete, setToDelete] = useState<Income | null>(null);
  const deleteIncomes = useUndoableDelete("incomes", deleteIncomesOnServer);

  function confirmDelete() {
    if (!toDelete) return;
    deleteIncomes([toDelete], tc("deletedToast", { label: toDelete.source }));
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
  const columns = useMemo<TableColumn<Income>[]>(() => [
    {
      id: "date",
      header: t("colDate"),
      cell: (row) => <span className="text-muted-foreground">{fmt.date(row.date)}</span>,
    },
    {
      id: "source",
      header: t("colSource"),
      cell: (row) => (
        <div className="max-w-37.5 sm:max-w-75 lg:max-w-md">
          <p className="font-medium text-foreground truncate" title={row.source}>
            {row.source}
            {row.transferId && (
              <Badge className="ml-2 border-0 bg-primary/10 text-primary text-[10px]" title={tc("internalTransferHint")}>
                {tc("internalTransfer")}
              </Badge>
            )}
          </p>
          {row.notes && (
            <p className="text-xs text-muted-foreground truncate" title={row.notes}>{row.notes}</p>
          )}
        </div>
      ),
    },
    {
      id: "category",
      header: t("colCategory"),
      cell: (row) => (
        <Badge className={`text-xs font-medium border-0 ${CATEGORY_COLORS[row.category] ?? "bg-muted text-muted-foreground"}`}>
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
        <span className="font-semibold text-income">{fmt.money(row.amount)}</span>
      ),
    },
    {
      id: "notes",
      header: t("colNotes"),
      truncate: true,
      title: (row) => row.notes ?? "",
      cell: (row) => (
        <span className="text-muted-foreground text-xs">{row.notes ?? "—"}</span>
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
          <Button size="sm" className="gap-1.5 cursor-pointer bg-income hover:bg-income/90 text-white" onClick={openAdd}>
            <Plus className="h-4 w-4" />
            {t("addIncome")}
          </Button>
        }
      />

      {/* Stat cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <StatCard
          label={t("totalIncome")}
          value={fmt.money(totalInc)}
          icon={TrendingUp}
          iconClassName="bg-income/10 text-income"
        />
        <StatCard
          label={t("thisMonth")}
          value={fmt.money(thisMonth)}
          icon={Calendar}
          iconClassName="bg-muted text-muted-foreground"
        />
        <StatCard
          label={t("records")}
          value={String(recordCount)}
          icon={Hash}
          iconClassName="bg-muted text-muted-foreground"
        />
        <StatCard
          label={t("monthlyAvg")}
          value={fmt.money(avgData.income)}
          icon={BarChart2}
          iconClassName="bg-brand-gold/10 text-brand-gold"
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
      <BulkActions type="income" selected={selected} categories={incomeCategories} onClear={clearSelection} />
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
            <span className="font-medium">{toDelete.source}</span>
            {" · "}
            {fmt.date(toDelete.date)}
            {" · "}
            {fmt.signedMoney(toDelete.amount, "+")}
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
        saveLabel={editing ? tc("saveChanges") : t("addIncome")}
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
            <label className="text-xs font-medium text-muted-foreground">{t("sourceDesc")}</label>
            <Input placeholder={t("sourcePlaceholder")} value={form.source}
              onChange={(e) => setForm((f) => ({ ...f, source: e.target.value }))} />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">{tc("category")}</label>
            <select
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer"
              value={form.category}
              onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as IncomeCategoryName }))}
            >
              {incomeCategories.map((c) => <option key={c.id} value={c.name}>{catLabel(c.name)}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground">{t("notesOptional")}</label>
            <Input placeholder={t("notesPlaceholder")} value={form.notes ?? ""}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} />
          </div>
          <AccountSelect value={form.accountId ?? ""} onChange={(v) => setForm((f) => ({ ...f, accountId: v }))} />
          {error && <p className="text-sm text-destructive">{tc("errorGeneric")}</p>}
        </div>
      </AddEditDialog>
    </>
  );
}
