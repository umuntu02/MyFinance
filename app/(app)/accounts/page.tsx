"use client";

import { useMemo, useState } from "react";
import { Landmark, Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { createAccount, deleteAccount, updateAccount } from "@/app/actions/accounts";
import { accountBalance } from "@/lib/forecast";
import { localToday } from "@/lib/dates";
import { PageHeader } from "@/components/shared/page-header";
import { PageLoading } from "@/components/shared/page-loading";
import { SectionCard } from "@/components/shared/section-card";
import { AddEditDialog } from "@/components/shared/add-edit-dialog";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/hooks/use-format";
import type { BankAccount } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Bank accounts (phase 3). The user enters each account's balance as read on
// their bank at a date; the current balance adds the account's transactions
// dated after it. Transactions without an account belong to the main account
// (the first one created). Deleting an account never deletes a transaction:
// they go back to the main account.
// ─────────────────────────────────────────────────────────────────────────────

type Form = { name: string; balance: string; balanceDate: string };

export default function AccountsPage() {
  const hydrated = useFinanceStore((s) => s.hydrated);
  const accounts = useFinanceStore((s) => s.bankAccounts);
  const incomes = useFinanceStore((s) => s.incomes);
  const expenses = useFinanceStore((s) => s.expenses);
  const upsertAccount = useFinanceStore((s) => s.upsertAccount);
  const t = useTranslations("accounts");
  const tc = useTranslations("common");
  const fmt = useFormat();

  const rows = useMemo(
    () =>
      accounts.map((a) => ({
        account: a,
        current: accountBalance(a, incomes, expenses),
        count:
          incomes.filter((i) => (i.accountId ? i.accountId === a.id : a.isMain)).length +
          expenses.filter((e) => (e.accountId ? e.accountId === a.id : a.isMain)).length,
      })),
    [accounts, incomes, expenses],
  );
  const total = rows.reduce((s, r) => s + r.current, 0);

  const [editing, setEditing] = useState<BankAccount | "new" | null>(null);
  const [form, setForm] = useState<Form>({ name: "", balance: "", balanceDate: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"" | "generic" | "duplicate" | "invalid">("");
  const [toDelete, setToDelete] = useState<BankAccount | null>(null);
  const [deleteError, setDeleteError] = useState(false);

  function openNew() {
    setForm({ name: accounts.length === 0 ? t("mainDefaultName") : "", balance: "", balanceDate: localToday() });
    setError("");
    setEditing("new");
  }

  function openEdit(a: BankAccount) {
    setForm({ name: a.name, balance: String(a.balance), balanceDate: a.balanceDate });
    setError("");
    setEditing(a);
  }

  async function save() {
    const balance = Number(form.balance.replace(/\s/g, "").replace(",", "."));
    if (!form.name.trim() || !Number.isFinite(balance) || !/^\d{4}-\d{2}-\d{2}$/.test(form.balanceDate)) {
      setError("invalid");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const input = { name: form.name.trim(), balance, balanceDate: form.balanceDate };
      const saved = editing === "new" ? await createAccount(input) : await updateAccount((editing as BankAccount).id, input);
      upsertAccount(saved);
      setEditing(null);
    } catch (e) {
      setError(e instanceof Error && e.message.includes("DUPLICATE") ? "duplicate" : "generic");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!toDelete) return;
    setDeleteError(false);
    try {
      await deleteAccount(toDelete.id);
      // Its transactions now belong to the main account.
      const s = useFinanceStore.getState();
      const back = (list: { id: string; accountId?: string }[]) =>
        Object.fromEntries(list.filter((x) => x.accountId === toDelete.id).map((x) => [x.id, undefined]));
      s.patchAccounts("incomes", back(s.incomes));
      s.patchAccounts("expenses", back(s.expenses));
      useFinanceStore.setState({ bankAccounts: s.bankAccounts.filter((a) => a.id !== toDelete.id) });
    } catch {
      setDeleteError(true);
    }
  }

  if (!hydrated) return <PageLoading cards={2} />;

  return (
    <>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        actions={
          <Button className="gap-2 cursor-pointer" onClick={openNew}>
            <Plus className="h-4 w-4" />
            {accounts.length === 0 ? t("setMain") : t("add")}
          </Button>
        }
      />

      {deleteError && <p className="mb-3 text-sm text-destructive">{tc("errorGeneric")}</p>}

      <SectionCard title={accounts.length ? t("totalBalance", { amount: fmt.money(total) }) : t("title")}>
        <p className="mb-3 text-xs text-muted-foreground">{t("howComputed")}</p>
        {rows.length === 0 ? (
          <div className="py-6 text-center text-sm text-muted-foreground">
            <p>{t("empty")}</p>
            <Button variant="outline" size="sm" className="mt-3 cursor-pointer" onClick={openNew}>
              {t("setMain")}
            </Button>
          </div>
        ) : (
          <ul className="-mx-5 divide-y divide-border px-5">
            {rows.map(({ account: a, current, count }) => (
              <li key={a.id} className="flex items-center gap-3 py-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Landmark className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {a.name}
                    {a.isMain && <span className="ml-2 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{t("main")}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("enteredBalance", { amount: fmt.money(a.balance), date: fmt.date(a.balanceDate) })} · {t("operations", { count })}
                  </p>
                </div>
                <p className={`shrink-0 text-sm font-semibold tabular-nums ${current < 0 ? "text-expense" : ""}`}>{fmt.money(current)}</p>
                <Button variant="ghost" size="icon" className="h-8 w-8 cursor-pointer" aria-label={t("edit")} onClick={() => openEdit(a)}>
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
                {!a.isMain && (
                  <Button variant="ghost" size="icon" className="h-8 w-8 cursor-pointer text-muted-foreground hover:text-expense" aria-label={t("delete")} onClick={() => setToDelete(a)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <AddEditDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing === "new" ? (accounts.length === 0 ? t("setMain") : t("add")) : t("edit")}
        description={t("dialogDesc")}
        onSave={save}
        saveLabel={tc("save")}
        isSaving={saving}
      >
        <div className="grid gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="acc-name">{t("name")}</label>
            <Input id="acc-name" value={form.name} maxLength={60} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="acc-balance">{t("balance")}</label>
              <Input id="acc-balance" inputMode="decimal" value={form.balance} placeholder="0,00" onChange={(e) => setForm((f) => ({ ...f, balance: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="acc-date">{t("balanceDate")}</label>
              <Input id="acc-date" type="date" value={form.balanceDate} onChange={(e) => setForm((f) => ({ ...f, balanceDate: e.target.value }))} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">{t("balanceHint")}</p>
          {error === "invalid" && <p className="text-sm text-destructive">{t("invalid")}</p>}
          {error === "duplicate" && <p className="text-sm text-destructive">{t("duplicate")}</p>}
          {error === "generic" && <p className="text-sm text-destructive">{tc("errorGeneric")}</p>}
        </div>
      </AddEditDialog>

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(open) => !open && setToDelete(null)}
        title={t("deleteTitle")}
        onConfirm={confirmDelete}
      >
        {toDelete && (
          <div className="space-y-1">
            <p className="font-medium">{toDelete.name}</p>
            <p className="text-xs text-muted-foreground">{t("deleteKeeps")}</p>
          </div>
        )}
      </ConfirmDialog>
    </>
  );
}
