"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { setCategoryBudget } from "@/app/actions/categories";
import { budgetUsage, type BudgetStatus } from "@/lib/budget";
import { counted } from "@/lib/selectors";
import { localToday } from "@/lib/dates";
import { SectionCard } from "@/components/shared/section-card";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/hooks/use-format";
import { useCategoryLabel } from "@/hooks/use-category-label";
import type { Category } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Budget per expense category (phase 3): an optional monthly amount, compared
// with this month's spending in that category (internal transfers left out).
// Same thresholds, colours AND texts as the global budget (lib/budget.ts).
// ─────────────────────────────────────────────────────────────────────────────

const BAR: Record<BudgetStatus, string> = {
  ok: "bg-income",
  warning: "bg-brand-gold",
  over: "bg-expense",
  none: "bg-muted-foreground/30",
};
const TEXT_CLASS: Record<BudgetStatus, string> = {
  ok: "text-income",
  warning: "text-brand-gold",
  over: "text-expense",
  none: "text-muted-foreground",
};
const TEXT_KEY: Record<BudgetStatus, string> = {
  ok: "onTrack",
  warning: "budgetWarning",
  over: "overBudget",
  none: "noBudget",
};

function BudgetRow({ category, spent }: { category: Category; spent: number }) {
  const t = useTranslations("expenses");
  const tb = useTranslations("categoryBudgets");
  const tc = useTranslations("common");
  const fmt = useFormat();
  const catLabel = useCategoryLabel();
  const setCache = useFinanceStore((s) => s.setCategoryBudget);

  const initial = category.monthlyBudget ? String(category.monthlyBudget) : "";
  const [value, setValue] = useState(initial);
  const [state, setState] = useState<"idle" | "saving" | "error" | "invalid">("idle");

  const usage = budgetUsage(spent, category.monthlyBudget ?? 0);

  async function commit() {
    const raw = value.replace(/\s/g, "").replace(",", ".");
    if (raw === initial) return;
    const amount = raw === "" ? null : Number(raw);
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
      setState("invalid");
      return;
    }
    setState("saving");
    try {
      const saved = await setCategoryBudget(category.id, amount);
      setCache(category.id, saved.monthlyBudget);
      setState("idle");
    } catch {
      setState("error");
    }
  }

  return (
    <li className="py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{catLabel(category.name)}</p>
          <p className={`text-xs ${TEXT_CLASS[usage.status]}`}>
            {tb("spent", { amount: fmt.money(spent) })} ·{" "}
            {t(TEXT_KEY[usage.status], { percent: fmt.percent(usage.percent, 0) })}
          </p>
        </div>
        <label className="sr-only" htmlFor={`budget-${category.id}`}>{tb("budgetFor", { category: catLabel(category.name) })}</label>
        <Input
          id={`budget-${category.id}`}
          className="h-8 w-28 text-right"
          inputMode="decimal"
          placeholder={tb("none")}
          value={value}
          disabled={state === "saving"}
          onChange={(e) => {
            setValue(e.target.value);
            if (state !== "saving") setState("idle");
          }}
          onBlur={commit}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
      </div>
      {usage.status !== "none" && (
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={`h-full rounded-full ${BAR[usage.status]}`}
            style={{ width: `${Math.min(100, usage.percent)}%` }}
            role="progressbar"
            aria-valuenow={Math.round(usage.percent)}
            aria-valuemin={0}
            aria-valuemax={100}
          />
        </div>
      )}
      {state === "invalid" && <p className="mt-1 text-xs text-destructive">{tb("invalid")}</p>}
      {state === "error" && <p className="mt-1 text-xs text-destructive">{tc("errorGeneric")}</p>}
    </li>
  );
}

export function CategoryBudgets() {
  const expenses = useFinanceStore((s) => s.expenses);
  const categories = useFinanceStore((s) => s.expenseCategories);
  const tb = useTranslations("categoryBudgets");

  const spentByCategory = useMemo(() => {
    const ym = localToday().slice(0, 7);
    const m = new Map<string, number>();
    for (const e of counted(expenses)) {
      if (e.date.slice(0, 7) === ym) m.set(e.category, (m.get(e.category) ?? 0) + e.amount);
    }
    return m;
  }, [expenses]);

  const rows = useMemo(
    () =>
      [...categories].sort(
        (a, b) =>
          Number(Boolean(b.monthlyBudget)) - Number(Boolean(a.monthlyBudget)) ||
          (spentByCategory.get(b.name) ?? 0) - (spentByCategory.get(a.name) ?? 0),
      ),
    [categories, spentByCategory],
  );

  return (
    <SectionCard title={tb("title")} className="mt-4">
      <p className="mb-2 text-xs text-muted-foreground">{tb("hint")}</p>
      <ul className="-mx-5 divide-y divide-border px-5">
        {rows.map((c) => (
          <BudgetRow key={`${c.id}-${c.monthlyBudget ?? ""}`} category={c} spent={spentByCategory.get(c.name) ?? 0} />
        ))}
      </ul>
    </SectionCard>
  );
}
