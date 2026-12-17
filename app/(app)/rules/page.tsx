"use client";

import { useMemo, useState } from "react";
import { ArrowRight, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { deleteRules, saveRule, updateRule } from "@/app/actions/rules";
import { DEFAULT_RULES } from "@/lib/categorize";
import { PageHeader } from "@/components/shared/page-header";
import { PageLoading } from "@/components/shared/page-loading";
import { SectionCard } from "@/components/shared/section-card";
import { AddEditDialog } from "@/components/shared/add-edit-dialog";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { useUndoableDelete } from "@/hooks/use-undoable-delete";
import { useCategoryLabel } from "@/hooks/use-category-label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import type { CategoryRule } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Categorisation rules (phase 2). The user's rules (learnt from their
// corrections, or added here) come first; the built-in keywords apply only
// when none of them matches. Used at import time.
// ─────────────────────────────────────────────────────────────────────────────

const SELECT_CLASS =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer";

type Form = { type: "income" | "expense"; keyword: string; category: string };

export default function RulesPage() {
  const hydrated = useFinanceStore((s) => s.hydrated);
  const rules = useFinanceStore((s) => s.categoryRules);
  const incomeCategories = useFinanceStore((s) => s.incomeCategories);
  const expenseCategories = useFinanceStore((s) => s.expenseCategories);
  const upsertRule = useFinanceStore((s) => s.upsertRule);
  const t = useTranslations("rules");
  const tc = useTranslations("common");
  const catLabel = useCategoryLabel();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<CategoryRule | null>(null);
  const [form, setForm] = useState<Form>({ type: "expense", keyword: "", category: "" });
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState(false);
  const [showBuiltIn, setShowBuiltIn] = useState(false);

  const categoriesFor = (type: Form["type"]) => (type === "income" ? incomeCategories : expenseCategories);

  function openAdd() {
    setEditing(null);
    setError(false);
    setForm({ type: "expense", keyword: "", category: expenseCategories[0]?.name ?? "" });
    setDialogOpen(true);
  }

  function openEdit(rule: CategoryRule) {
    setEditing(rule);
    setError(false);
    setForm({ type: rule.type, keyword: rule.keyword, category: rule.category });
    setDialogOpen(true);
  }

  async function handleSave() {
    if (!form.keyword.trim() || !form.category) return;
    setIsSaving(true);
    setError(false);
    try {
      const saved = editing ? await updateRule(editing.id, form) : await saveRule(form);
      if (editing && editing.id !== saved.id) useFinanceStore.getState().removeItems("categoryRules", [editing.id]);
      upsertRule(saved);
      setDialogOpen(false);
    } catch {
      setError(true);
    } finally {
      setIsSaving(false);
    }
  }

  const [toDelete, setToDelete] = useState<CategoryRule | null>(null);
  const removeRules = useUndoableDelete("categoryRules", deleteRules);

  // Built-in rules grouped by category, for reference.
  const builtIn = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const r of DEFAULT_RULES) {
      const key = `${r.type}|${r.category}`;
      m.set(key, [...(m.get(key) ?? []), r.keyword]);
    }
    return [...m.entries()].map(([key, keywords]) => {
      const [type, category] = key.split("|");
      return { type, category, keywords };
    });
  }, []);

  if (!hydrated) return <PageLoading cards={2} />;

  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <div className="space-y-4">
        <SectionCard
          title={t("yourRules")}
          headerExtra={
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
              onClick={openAdd}
            >
              <Plus className="h-3.5 w-3.5" />
              {t("addRule")}
            </Button>
          }
        >
          <p className="mb-3 text-xs text-muted-foreground">{t("priorityNote")}</p>
          {rules.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">{t("empty")}</p>
          ) : (
            <ul className="-mx-5 divide-y divide-border px-5">
              {rules.map((rule) => (
                <li key={rule.id} className="flex items-center gap-3 py-2.5">
                  <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{rule.keyword}</code>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{catLabel(rule.category)}</span>
                  <Badge
                    className={`border-0 text-[10px] ${rule.type === "income" ? "bg-income/10 text-income" : "bg-expense/10 text-expense"}`}
                  >
                    {rule.type === "income" ? t("typeIncome") : t("typeExpense")}
                  </Badge>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 cursor-pointer text-muted-foreground hover:text-foreground"
                    onClick={() => openEdit(rule)}
                    aria-label={tc("edit")}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7 cursor-pointer text-muted-foreground hover:text-expense"
                    onClick={() => setToDelete(rule)}
                    aria-label={tc("delete")}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard
          title={t("builtInRules")}
          headerExtra={
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
              onClick={() => setShowBuiltIn((v) => !v)}
              aria-expanded={showBuiltIn}
            >
              {showBuiltIn ? t("hide") : t("show")}
            </Button>
          }
        >
          <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {t("builtInNote")}
          </p>
          {showBuiltIn && (
            <ul className="mt-3 space-y-2">
              {builtIn.map((g) => (
                <li key={`${g.type}|${g.category}`} className="text-xs">
                  <span className="font-medium text-foreground">{catLabel(g.category)}</span>
                  <span className="text-muted-foreground"> — {g.keywords.join(", ")}</span>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>

      <AddEditDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={editing ? t("editTitle") : t("addTitle")}
        description={t("dialogDesc")}
        onSave={handleSave}
        saveLabel={editing ? tc("saveChanges") : t("addRule")}
        isSaving={isSaving}
      >
        <div className="grid gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="rule-keyword">
              {t("keyword")}
            </label>
            <Input
              id="rule-keyword"
              placeholder={t("keywordPlaceholder")}
              value={form.keyword}
              onChange={(e) => setForm((f) => ({ ...f, keyword: e.target.value }))}
            />
            <p className="text-xs text-muted-foreground">{t("keywordHint")}</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="rule-type">{t("type")}</label>
              <select
                id="rule-type"
                className={SELECT_CLASS}
                value={form.type}
                onChange={(e) => {
                  const type = e.target.value as Form["type"];
                  setForm((f) => ({ ...f, type, category: categoriesFor(type)[0]?.name ?? "" }));
                }}
              >
                <option value="expense">{t("typeExpense")}</option>
                <option value="income">{t("typeIncome")}</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="rule-category">{tc("category")}</label>
              <select
                id="rule-category"
                className={SELECT_CLASS}
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
              >
                {categoriesFor(form.type).map((c) => (
                  <option key={c.id} value={c.name}>{catLabel(c.name)}</option>
                ))}
              </select>
            </div>
          </div>
          {error && <p className="text-sm text-destructive">{tc("errorGeneric")}</p>}
        </div>
      </AddEditDialog>

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title={t("deleteTitle")}
        onConfirm={() => toDelete && removeRules([toDelete], tc("deletedToast", { label: toDelete.keyword }))}
      >
        {toDelete && (
          <p className="text-sm">
            <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{toDelete.keyword}</code> → {catLabel(toDelete.category)}
          </p>
        )}
      </ConfirmDialog>
    </>
  );
}
