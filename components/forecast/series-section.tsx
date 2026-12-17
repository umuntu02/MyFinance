"use client";

import { useMemo, useState } from "react";
import { Loader2, Pause, Pencil, Play, Plus, Square } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { createSeries, setSeriesPaused, stopSeries, updateSeries, type SeriesForm } from "@/app/actions/schedule";
import { dateInMonth, displayName, keywordsOf, nextDueDate, nextMonth, usualDay } from "@/lib/schedule";
import { SectionCard } from "@/components/shared/section-card";
import { AddEditDialog } from "@/components/shared/add-edit-dialog";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { AccountSelect } from "@/components/shared/account-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/hooks/use-format";
import { useCategoryLabel } from "@/hooks/use-category-label";
import type { Recurring } from "@/types";
import { Field, SELECT_CLASS, StatusBadge, type Run } from "./shared";

// Phase 5: recurring charges and incomes (salary included), created, edited,
// paused and stopped by hand. Their occurrences feed the forecast.

type Form = {
  type: "income" | "expense";
  label: string;
  amount: string;
  category: string;
  accountId: string;
  frequency: "weekly" | "monthly";
  day: string;
  firstDate: string;
  keywords: string;
  variableAmount: boolean;
  endDate: string;
};

/** First date with that day of the month, today or later. */
function firstWithDay(today: string, day: number): string {
  const d = dateInMonth(today.slice(0, 7), day);
  return d >= today ? d : dateInMonth(nextMonth(today.slice(0, 7)), day);
}

export function SeriesSection({ today, run, busy }: { today: string; run: Run; busy: string | null }) {
  const recurrings = useFinanceStore((s) => s.recurrings);
  const occurrences = useFinanceStore((s) => s.occurrences);
  const incomeCategories = useFinanceStore((s) => s.incomeCategories);
  const expenseCategories = useFinanceStore((s) => s.expenseCategories);
  const t = useTranslations("forecast");
  const tc = useTranslations("common");
  const fmt = useFormat();
  const catLabel = useCategoryLabel();

  const [editing, setEditing] = useState<Recurring | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [stopping, setStopping] = useState<Recurring | null>(null);

  const { active, stopped } = useMemo(() => {
    const confirmed = recurrings.filter((r) => r.status === "confirmed");
    const isStopped = (r: Recurring) => Boolean(r.endDate && r.endDate <= today);
    const order = (a: Recurring, b: Recurring) =>
      Number(a.type === "expense") - Number(b.type === "expense") || usualDay(a) - usualDay(b) || a.label.localeCompare(b.label);
    return {
      active: confirmed.filter((r) => !isStopped(r)).sort(order),
      stopped: confirmed.filter(isStopped).sort(order),
    };
  }, [recurrings, today]);

  function openNew(type: "income" | "expense") {
    const day = Number(today.slice(8, 10));
    setEditing(null);
    setInvalid(false);
    setForm({
      type, label: "", amount: "", category: type === "income" ? "Salary" : "Other",
      accountId: "", frequency: "monthly", day: String(day), firstDate: firstWithDay(today, day), keywords: "",
      variableAmount: false, endDate: "",
    });
  }

  function openEdit(r: Recurring) {
    setEditing(r);
    setInvalid(false);
    setForm({
      type: r.type, label: displayName(r.label), amount: String(r.amount), category: r.category, accountId: r.accountId ?? "",
      frequency: r.frequency, day: String(usualDay(r)), firstDate: r.lastDate, keywords: keywordsOf(r).join(", "),
      variableAmount: r.variableAmount, endDate: r.endDate ?? "",
    });
  }

  async function save() {
    if (!form) return;
    const amount = Number(form.amount.replace(",", "."));
    const day = form.frequency === "weekly" ? Number(form.firstDate.slice(8, 10)) : Number(form.day);
    if (!form.label.trim() || !(amount >= 0) || !Number.isInteger(day) || day < 1 || day > 31 || !/^\d{4}-\d{2}-\d{2}$/.test(form.firstDate)) {
      setInvalid(true);
      return;
    }
    const input: SeriesForm = {
      type: form.type, label: form.label.trim(), amount, category: form.category, accountId: form.accountId || null,
      frequency: form.frequency, dayOfMonth: day,
      keywords: form.keywords.split(",").map((k) => k.trim()).filter(Boolean).slice(0, 5),
      variableAmount: form.variableAmount, endDate: form.endDate || null,
      ...(editing ? {} : { firstDate: form.firstDate }),
    };
    const ok = await run(editing?.id ?? "new-series", () => (editing ? updateSeries(editing.id, input) : createSeries(input)));
    if (ok) setForm(null);
  }

  const categories = form?.type === "income" ? incomeCategories : expenseCategories;
  const freq = (f: "weekly" | "monthly") => t(f === "weekly" ? "weekly" : "monthly");

  /** The open occurrence if any (possibly late), else the next date after those already handled. */
  function nextFor(r: Recurring): string | null {
    const mine = occurrences.filter((o) => o.recurringId === r.id);
    const open = mine.filter((o) => o.status === "due").map((o) => o.dueDate).sort()[0];
    if (open) return open;
    const handled = mine.map((o) => o.dueDate).sort().pop();
    return nextDueDate(r, handled && handled > today ? handled : today, handled);
  }

  function row(r: Recurring, isStopped: boolean) {
    const next = nextFor(r);
    const sign = r.type === "income" ? "+" : "-";
    return (
      <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className={`min-w-0 break-words text-sm font-medium sm:truncate ${isStopped ? "text-muted-foreground" : ""}`} title={r.label}>{displayName(r.label)}</p>
            {r.type === "income" && <StatusBadge kind="paid">{t("income")}</StatusBadge>}
            {r.paused && <StatusBadge kind="neutral">{t("paused")}</StatusBadge>}
            {r.variableAmount && <StatusBadge kind="neutral">{t("variable")}</StatusBadge>}
          </div>
          <p className="text-xs text-muted-foreground">
            <span className={r.type === "income" ? "text-income" : "text-expense"}>{fmt.signedMoney(r.amount, sign)}</span>
            {" · "}{freq(r.frequency)}
            {r.frequency === "monthly" && <> · {t("dayLabel", { day: usualDay(r) })}</>}
            {" · "}{catLabel(r.category)}
            {" · "}
            {isStopped
              ? t("stopped", { date: fmt.date(r.endDate!) })
              : r.paused ? t("noNext") : next ? t("nextOn", { date: fmt.date(next) }) : t("noNext")}
            {!isStopped && r.endDate && <> · {t("endsOn", { date: fmt.date(r.endDate) })}</>}
          </p>
          <p className="truncate text-xs text-muted-foreground" title={keywordsOf(r).join(", ")}>
            {t("keywordsShort", { list: keywordsOf(r).join(", ") })}
          </p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button size="sm" variant="ghost" className="h-8 gap-1 px-2 cursor-pointer" disabled={busy !== null} onClick={() => openEdit(r)} aria-label={`${tc("edit")} : ${displayName(r.label)}`}>
            <Pencil className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{tc("edit")}</span>
          </Button>
          {!isStopped && (
            <>
              <Button
                size="sm" variant="ghost" className="h-8 gap-1 px-2 cursor-pointer" disabled={busy !== null}
                onClick={() => run(r.id, () => setSeriesPaused(r.id, !r.paused))}
              >
                {busy === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : r.paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                {r.paused ? t("resume") : t("pause")}
              </Button>
              <Button size="sm" variant="ghost" className="h-8 gap-1 px-2 cursor-pointer text-muted-foreground" disabled={busy !== null} onClick={() => setStopping(r)}>
                <Square className="h-3.5 w-3.5" />
                {t("stop")}
              </Button>
            </>
          )}
        </div>
      </li>
    );
  }

  return (
    <SectionCard
      title={t("seriesTitle", { count: active.length })}
      className="mb-4"
      headerExtra={
        <div className="flex gap-2">
          <Button size="sm" variant="outline" className="h-8 gap-1 cursor-pointer" onClick={() => openNew("income")}>
            <Plus className="h-3.5 w-3.5" />{t("addIncome")}
          </Button>
          <Button size="sm" className="h-8 gap-1 cursor-pointer" onClick={() => openNew("expense")}>
            <Plus className="h-3.5 w-3.5" />{t("addCharge")}
          </Button>
        </div>
      }
    >
      {active.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t("noSeries")}</p>
      ) : (
        <ul className="-mx-5 divide-y divide-border px-5">{active.map((r) => row(r, false))}</ul>
      )}
      {stopped.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{t("stoppedSection", { count: stopped.length })}</summary>
          <ul className="-mx-5 divide-y divide-border px-5">{stopped.map((r) => row(r, true))}</ul>
        </details>
      )}

      <AddEditDialog
        open={form !== null}
        onOpenChange={(o) => !o && setForm(null)}
        title={form ? t(editing ? (form.type === "income" ? "editIncome" : "editCharge") : (form.type === "income" ? "addIncome" : "addCharge")) : ""}
        onSave={save}
        saveLabel={tc("save")}
        isSaving={busy !== null}
      >
        {form && (
          <>
            <Field label={t("fieldName")} htmlFor="s-label">
              <Input id="s-label" maxLength={200} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("fieldAmount")} htmlFor="s-amount">
                <Input id="s-amount" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
              </Field>
              <Field label={tc("category")} htmlFor="s-category">
                <select id="s-category" className={SELECT_CLASS} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  {!categories.some((c) => c.name === form.category) && <option value={form.category}>{catLabel(form.category)}</option>}
                  {categories.map((c) => <option key={c.id} value={c.name}>{catLabel(c.name)}</option>)}
                </select>
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t("fieldFrequency")} htmlFor="s-frequency">
                <select id="s-frequency" className={SELECT_CLASS} value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value as "weekly" | "monthly" })}>
                  <option value="monthly">{t("monthly")}</option>
                  <option value="weekly">{t("weekly")}</option>
                </select>
              </Field>
              {form.frequency === "monthly" && (
                <Field label={t("fieldDay")} htmlFor="s-day">
                  <Input
                    id="s-day" type="number" min={1} max={31} value={form.day}
                    onChange={(e) => {
                      const day = Number(e.target.value);
                      setForm({ ...form, day: e.target.value, ...(!editing && day >= 1 && day <= 31 ? { firstDate: firstWithDay(today, day) } : {}) });
                    }}
                  />
                </Field>
              )}
            </div>
            {form.frequency === "monthly" && <p className="-mt-2 text-xs text-muted-foreground">{t("dayHint")}</p>}
            {!editing && (
              <Field label={t("fieldFirst")} htmlFor="s-first">
                <Input id="s-first" type="date" value={form.firstDate} onChange={(e) => setForm({ ...form, firstDate: e.target.value })} />
              </Field>
            )}
            <AccountSelect value={form.accountId} onChange={(v) => setForm({ ...form, accountId: v })} />
            <Field label={t("fieldKeywords")} htmlFor="s-keywords" hint={t("keywordsHint")}>
              <Input id="s-keywords" maxLength={200} value={form.keywords} placeholder="free mobile" onChange={(e) => setForm({ ...form, keywords: e.target.value })} />
            </Field>
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 cursor-pointer" checked={form.variableAmount} onChange={(e) => setForm({ ...form, variableAmount: e.target.checked })} />
              <span>{t("fieldVariable")}</span>
            </label>
            <Field label={t("fieldEnd")} htmlFor="s-end">
              <Input id="s-end" type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
            </Field>
            {invalid && <p className="text-sm text-destructive">{t("invalidSeries")}</p>}
          </>
        )}
      </AddEditDialog>

      <ConfirmDialog
        open={stopping !== null}
        onOpenChange={(o) => !o && setStopping(null)}
        title={stopping ? t("stopTitle", { label: displayName(stopping.label) }) : ""}
        confirmLabel={t("stop")}
        description={t("stopDesc")}
        onConfirm={() => {
          const r = stopping;
          setStopping(null);
          if (r) void run(r.id, () => stopSeries(r.id));
        }}
      />
    </SectionCard>
  );
}
