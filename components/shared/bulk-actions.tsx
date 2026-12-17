"use client";

import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";
import { Tag, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useUndoable } from "@/components/providers/undo-provider";
import { useUndoableDelete } from "@/hooks/use-undoable-delete";
import { useCategoryLabel } from "@/hooks/use-category-label";
import { useFinanceStore } from "@/store/useFinanceStore";
import { bulkDelete, bulkSetCategory } from "@/app/actions/bulk";
import type { Category } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Bulk edit bar (phase 2): shown above the income / expense table when lines
// are selected. Change category or delete — both confirmed first, applied on
// screen at once, sent to the server only after the undo delay.
// ─────────────────────────────────────────────────────────────────────────────

type Props = {
  type: "income" | "expense";
  selected: ReadonlySet<string>;
  categories: Category[];
  onClear: () => void;
};

const SELECT_CLASS =
  "rounded-md border border-input bg-background px-2 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer";

const deleteIncomesOnServer = (ids: string[]) => bulkDelete("income", ids);
const deleteExpensesOnServer = (ids: string[]) => bulkDelete("expense", ids);

export function BulkActions({ type, selected, categories, onClear }: Props) {
  const tc = useTranslations("common");
  const catLabel = useCategoryLabel();
  const schedule = useUndoable();
  const key = type === "income" ? "incomes" : "expenses";
  const removeIncomes = useUndoableDelete("incomes", deleteIncomesOnServer);
  const removeExpenses = useUndoableDelete("expenses", deleteExpensesOnServer);

  const [category, setCategory] = useState("");
  const [confirm, setConfirm] = useState<"delete" | "category" | null>(null);
  const count = selected.size;

  const doDelete = useCallback(() => {
    const message = tc("bulkDeletedToast", { count });
    if (type === "income") {
      removeIncomes(useFinanceStore.getState().incomes.filter((x) => selected.has(x.id)), message);
    } else {
      removeExpenses(useFinanceStore.getState().expenses.filter((x) => selected.has(x.id)), message);
    }
    onClear();
  }, [count, onClear, removeExpenses, removeIncomes, selected, tc, type]);

  const doRecategorize = useCallback(() => {
    if (!category) return;
    const state = useFinanceStore.getState();
    const list = (state[key] as { id: string; category: string }[]).filter((x) => selected.has(x.id));
    const previous = Object.fromEntries(list.map((x) => [x.id, x.category]));
    const next = Object.fromEntries(list.map((x) => [x.id, category]));
    const ids = list.map((x) => x.id);
    state.patchCategories(key, next);
    schedule({
      message: tc("bulkUpdatedToast", { count: ids.length, category: catLabel(category) }),
      commit: () => bulkSetCategory(type, ids, category),
      undo: () => useFinanceStore.getState().patchCategories(key, previous),
      failedMessage: tc("bulkFailed"),
    });
    onClear();
  }, [catLabel, category, key, onClear, schedule, selected, tc, type]);

  if (count === 0) return null;

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/40 px-3 py-2 text-sm">
        <span className="font-medium">{tc("selected", { count })}</span>
        <span className="mx-1 h-4 w-px bg-border" aria-hidden />
        <label className="sr-only" htmlFor={`bulk-category-${type}`}>{tc("changeCategory")}</label>
        <select
          id={`bulk-category-${type}`}
          className={SELECT_CLASS}
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">{tc("changeCategory")}…</option>
          {categories.map((c) => (
            <option key={c.id} value={c.name}>{catLabel(c.name)}</option>
          ))}
        </select>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1 cursor-pointer"
          disabled={!category}
          onClick={() => setConfirm("category")}
        >
          <Tag className="h-3.5 w-3.5" />
          {tc("apply")}
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="h-8 gap-1 cursor-pointer text-expense hover:text-expense"
          onClick={() => setConfirm("delete")}
        >
          <Trash2 className="h-3.5 w-3.5" />
          {tc("delete")}
        </Button>
        <Button size="sm" variant="ghost" className="ml-auto h-8 gap-1 cursor-pointer" onClick={onClear}>
          <X className="h-3.5 w-3.5" />
          {tc("clearSelection")}
        </Button>
      </div>

      <ConfirmDialog
        open={confirm === "delete"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={tc("bulkDeleteTitle", { count })}
        onConfirm={doDelete}
      />
      <ConfirmDialog
        open={confirm === "category"}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={tc("bulkCategoryTitle", { count })}
        confirmLabel={tc("apply")}
        destructive={false}
        onConfirm={doRecategorize}
      >
        {category && tc("bulkCategoryTo", { category: catLabel(category) })}
      </ConfirmDialog>
    </>
  );
}
