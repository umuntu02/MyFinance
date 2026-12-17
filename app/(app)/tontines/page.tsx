"use client";

import { useState } from "react";
import { Pencil, Plus, Trash2, Users } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { createTontine, deleteTontine, setPotReceived, setRoundPaid, updateTontine } from "@/app/actions/tontines";
import { schedule, summary } from "@/lib/tontine";
import { localToday } from "@/lib/dates";
import { PageHeader } from "@/components/shared/page-header";
import { PageLoading } from "@/components/shared/page-loading";
import { SectionCard } from "@/components/shared/section-card";
import { AddEditDialog } from "@/components/shared/add-edit-dialog";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/hooks/use-format";
import type { Tontine } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Rotating tontines (phase 4): participants in turn order, contribution and
// schedule; the user ticks the rounds they paid and their pot once received.
// Unpaid rounds and the pot to come are counted in the forecast.
// ─────────────────────────────────────────────────────────────────────────────

type Form = { name: string; contribution: string; frequency: "monthly" | "weekly"; startDate: string; participants: string; myTurn: number };

const SELECT =
  "w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer";

function TontineCard({ tontine, onEdit, onDelete }: { tontine: Tontine; onEdit: () => void; onDelete: () => void }) {
  const t = useTranslations("tontines");
  const tc = useTranslations("common");
  const fmt = useFormat();
  const upsert = useFinanceStore((s) => s.upsertTontine);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const s = summary(tontine);
  const today = localToday();

  async function run(fn: () => Promise<Tontine>) {
    setBusy(true);
    setError(false);
    try {
      upsert(await fn());
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard
      title={tontine.name}
      headerExtra={
        <div className="flex gap-1">
          <Button variant="ghost" size="icon" className="h-7 w-7 cursor-pointer" aria-label={t("edit")} onClick={onEdit}>
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="icon" className="h-7 w-7 cursor-pointer text-muted-foreground hover:text-expense" aria-label={t("delete")} onClick={onDelete}>
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      }
    >
      <dl className="mb-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <div><dt className="text-xs text-muted-foreground">{t("contribution")}</dt><dd className="font-semibold">{fmt.money(tontine.contribution)} · {t(tontine.frequency)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">{t("paid")}</dt><dd className="font-semibold">{fmt.money(s.paid)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">{t("leftToPay")}</dt><dd className="font-semibold text-expense">{fmt.money(s.leftToPay)}</dd></div>
        <div>
          <dt className="text-xs text-muted-foreground">{t("myPot", { date: fmt.date(s.myDate) })}</dt>
          <dd className="font-semibold text-income">{fmt.money(s.pot)}</dd>
        </div>
      </dl>

      <ul className="-mx-5 divide-y divide-border px-5">
        {schedule(tontine).map((r) => (
          <li key={r.round} className={`flex items-center gap-3 py-2 text-sm ${r.isMine ? "font-medium" : ""}`}>
            <span className="w-8 shrink-0 text-xs text-muted-foreground">#{r.round}</span>
            <span className="w-24 shrink-0 text-xs text-muted-foreground">{fmt.date(r.date)}</span>
            <span className="min-w-0 flex-1 truncate">
              {r.isMine ? t("myTurnLabel", { name: r.recipient }) : t("receives", { name: r.recipient })}
            </span>
            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                className="h-4 w-4 cursor-pointer accent-primary"
                checked={r.paid}
                disabled={busy}
                onChange={(e) => run(() => setRoundPaid(tontine.id, r.round, e.target.checked))}
              />
              <span className={r.paid ? "text-income" : r.date < today ? "text-expense" : "text-muted-foreground"}>
                {r.paid ? t("roundPaid") : r.date < today ? t("roundLate") : t("roundToPay")}
              </span>
            </label>
          </li>
        ))}
      </ul>

      <label className="mt-3 flex cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="h-4 w-4 cursor-pointer accent-primary"
          checked={tontine.received}
          disabled={busy}
          onChange={(e) => run(() => setPotReceived(tontine.id, e.target.checked))}
        />
        {t("potReceived", { amount: fmt.money(s.pot) })}
      </label>
      {error && <p className="mt-2 text-sm text-destructive">{tc("errorGeneric")}</p>}
    </SectionCard>
  );
}

export default function TontinesPage() {
  const hydrated = useFinanceStore((s) => s.hydrated);
  const tontines = useFinanceStore((s) => s.tontines);
  const upsert = useFinanceStore((s) => s.upsertTontine);
  const t = useTranslations("tontines");
  const tc = useTranslations("common");

  const [editing, setEditing] = useState<Tontine | "new" | null>(null);
  const [form, setForm] = useState<Form>({ name: "", contribution: "", frequency: "monthly", startDate: "", participants: "", myTurn: 1 });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"" | "invalid" | "generic">("");
  const [toDelete, setToDelete] = useState<Tontine | null>(null);

  const names = form.participants.split("\n").map((n) => n.trim()).filter(Boolean);

  function openNew() {
    setForm({ name: "", contribution: "", frequency: "monthly", startDate: localToday(), participants: "", myTurn: 1 });
    setError("");
    setEditing("new");
  }

  function openEdit(x: Tontine) {
    setForm({
      name: x.name, contribution: String(x.contribution), frequency: x.frequency, startDate: x.startDate,
      participants: x.participants.join("\n"), myTurn: x.myTurn,
    });
    setError("");
    setEditing(x);
  }

  async function save() {
    const contribution = Number(form.contribution.replace(/\s/g, "").replace(",", "."));
    if (!form.name.trim() || !(contribution > 0) || names.length < 2 || form.myTurn > names.length || !form.startDate) {
      setError("invalid");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const input = { name: form.name.trim(), contribution, frequency: form.frequency, startDate: form.startDate, participants: names, myTurn: form.myTurn };
      upsert(editing === "new" ? await createTontine(input) : await updateTontine((editing as Tontine).id, input));
      setEditing(null);
    } catch {
      setError("generic");
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!toDelete) return;
    try {
      await deleteTontine(toDelete.id);
      useFinanceStore.setState((s) => ({ tontines: s.tontines.filter((x) => x.id !== toDelete.id) }));
    } catch {
      setError("generic");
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
            {t("add")}
          </Button>
        }
      />

      {tontines.length === 0 ? (
        <SectionCard title={t("title")}>
          <div className="py-6 text-center text-sm text-muted-foreground">
            <Users className="mx-auto mb-2 h-6 w-6" />
            <p>{t("empty")}</p>
          </div>
        </SectionCard>
      ) : (
        <div className="space-y-4">
          {tontines.map((x) => (
            <TontineCard key={x.id} tontine={x} onEdit={() => openEdit(x)} onDelete={() => setToDelete(x)} />
          ))}
        </div>
      )}

      <AddEditDialog
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        title={editing === "new" ? t("add") : t("edit")}
        description={t("dialogDesc")}
        onSave={save}
        saveLabel={tc("save")}
        isSaving={saving}
      >
        <div className="grid gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="ton-name">{t("name")}</label>
            <Input id="ton-name" maxLength={80} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="ton-amount">{t("contribution")}</label>
              <Input id="ton-amount" inputMode="decimal" value={form.contribution} onChange={(e) => setForm((f) => ({ ...f, contribution: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="ton-freq">{t("frequency")}</label>
              <select id="ton-freq" className={SELECT} value={form.frequency} onChange={(e) => setForm((f) => ({ ...f, frequency: e.target.value as Form["frequency"] }))}>
                <option value="monthly">{t("monthly")}</option>
                <option value="weekly">{t("weekly")}</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="ton-start">{t("startDate")}</label>
              <Input id="ton-start" type="date" value={form.startDate} onChange={(e) => setForm((f) => ({ ...f, startDate: e.target.value }))} />
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="ton-people">{t("participants")}</label>
            <textarea
              id="ton-people"
              rows={5}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
              value={form.participants}
              placeholder={t("participantsPlaceholder")}
              onChange={(e) => setForm((f) => ({ ...f, participants: e.target.value }))}
            />
            <p className="text-xs text-muted-foreground">{t("participantsHint")}</p>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="ton-turn">{t("myTurn")}</label>
            <select id="ton-turn" className={SELECT} value={form.myTurn} onChange={(e) => setForm((f) => ({ ...f, myTurn: Number(e.target.value) }))}>
              {(names.length ? names : [""]).map((n, i) => (
                <option key={i} value={i + 1}>#{i + 1} {n}</option>
              ))}
            </select>
          </div>
          {error === "invalid" && <p className="text-sm text-destructive">{t("invalid")}</p>}
          {error === "generic" && <p className="text-sm text-destructive">{tc("errorGeneric")}</p>}
        </div>
      </AddEditDialog>

      <ConfirmDialog open={toDelete !== null} onOpenChange={(o) => !o && setToDelete(null)} title={t("deleteTitle")} onConfirm={confirmDelete}>
        {toDelete && <p className="font-medium">{toDelete.name}</p>}
      </ConfirmDialog>
    </>
  );
}
