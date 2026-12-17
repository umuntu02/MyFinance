"use client";

import { useEffect, useMemo, useState } from "react";
import { Heart, Landmark, Target } from "lucide-react";
import { useTranslations } from "next-intl";

import { useFinanceStore } from "@/store/useFinanceStore";
import { getCoupleView, setCommonBudget, type CoupleView } from "@/app/actions/couple";
import { settlement } from "@/lib/couple";
import { budgetUsage, type BudgetStatus } from "@/lib/budget";
import { localToday } from "@/lib/dates";
import { PageHeader } from "@/components/shared/page-header";
import { PageLoading } from "@/components/shared/page-loading";
import { SectionCard } from "@/components/shared/section-card";
import { CoupleManager } from "@/components/couple/couple-manager";
import { Input } from "@/components/ui/input";
import { useFormat } from "@/hooks/use-format";
import { useCategoryLabel } from "@/hooks/use-category-label";
import type { Expense } from "@/types";

// ─────────────────────────────────────────────────────────────────────────────
// Couple space (phase 4): what the partner shares, read through
// getCoupleView() (server-checked), plus my own shared charges, who owes whom
// this month, and the common budget when both share it.
// ─────────────────────────────────────────────────────────────────────────────

const BAR: Record<BudgetStatus, string> = { ok: "bg-income", warning: "bg-brand-gold", over: "bg-expense", none: "bg-muted" };
const TEXT_KEY: Record<BudgetStatus, string> = { ok: "onTrack", warning: "budgetWarning", over: "overBudget", none: "noBudget" };

// owner undefined = my own charges.
function ChargeList({ items, owner }: { items: Expense[]; owner?: string }) {
  const fmt = useFormat();
  const t = useTranslations("couple");
  const catLabel = useCategoryLabel();
  if (items.length === 0) return <p className="py-3 text-sm text-muted-foreground">{owner ? t("noCharges", { name: owner }) : t("noMyCharges")}</p>;
  return (
    <ul className="divide-y divide-border">
      {items.map((e) => (
        <li key={e.id} className="flex items-center gap-3 py-2">
          <span className="w-16 shrink-0 text-xs text-muted-foreground">{fmt.dateShort(e.date)}</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm" title={e.description}>{e.description}</p>
            <p className="text-xs text-muted-foreground">
              {catLabel(e.category)} · {owner ? t("splitOf", { name: owner, percent: e.sharedPercent ?? 100 }) : t("mySplit", { percent: e.sharedPercent ?? 100 })}
            </p>
          </div>
          <span className="shrink-0 text-sm font-medium tabular-nums">{fmt.money(e.amount)}</span>
        </li>
      ))}
    </ul>
  );
}

export default function CouplePage() {
  const hydrated = useFinanceStore((s) => s.hydrated);
  const couple = useFinanceStore((s) => s.couple);
  const expenses = useFinanceStore((s) => s.expenses);
  const setCouple = useFinanceStore((s) => s.setCouple);
  const t = useTranslations("couple");
  const te = useTranslations("expenses");
  const tc = useTranslations("common");
  const fmt = useFormat();

  const [view, setView] = useState<CoupleView | null>(null);
  const [loadError, setLoadError] = useState(false);
  const linkKey = couple.link ? `${couple.link.id}|${couple.link.status}|${JSON.stringify(couple.link.myShares)}|${couple.link.commonBudget ?? ""}` : "";
  const accepted = couple.link?.status === "accepted";

  useEffect(() => {
    if (!hydrated || !accepted) return;
    let alive = true;
    getCoupleView()
      .then((v) => alive && (setView(v), setLoadError(false)))
      .catch(() => alive && setLoadError(true));
    return () => {
      alive = false;
    };
  }, [hydrated, accepted, linkKey]);

  const ym = localToday().slice(0, 7);
  const myCharges = useMemo(
    () => (couple.link?.myShares.charges ? expenses.filter((e) => e.sharedPercent != null && !e.transferId) : []),
    [couple.link?.myShares.charges, expenses],
  );
  // Pending charges are not spent yet (phase 5): listed, but not in the month's totals.
  const myMonth = myCharges.filter((e) => e.date.slice(0, 7) === ym && e.status !== "Pending");
  const theirMonth = (view?.partnerCharges ?? []).filter((e) => e.date.slice(0, 7) === ym && e.status !== "Pending");
  const balance = settlement(myMonth, theirMonth);
  const spentTogether = [...myMonth, ...theirMonth].reduce((s, e) => s + e.amount, 0);
  const bothBudget = Boolean(view?.myShares.budget && view?.partnerShares.budget);
  const usage = budgetUsage(spentTogether, view?.commonBudget ?? 0);

  const [budgetInput, setBudgetInput] = useState<string | null>(null);
  async function saveBudget() {
    if (budgetInput === null) return;
    const raw = budgetInput.replace(/\s/g, "").replace(",", ".");
    const amount = raw === "" ? null : Number(raw);
    if (amount !== null && !(amount >= 0)) return;
    try {
      setCouple(await setCommonBudget(amount));
      setBudgetInput(null);
    } catch {
      setLoadError(true);
    }
  }

  if (!hydrated) return <PageLoading cards={2} />;

  const partner = view?.partnerName ?? couple.link?.partnerName ?? "";

  return (
    <>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      {!accepted ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <CoupleManager />
          <SectionCard title={t("howTitle")}>
            <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground">
              <li>{t("how1")}</li>
              <li>{t("how2")}</li>
              <li>{t("how3")}</li>
            </ul>
          </SectionCard>
        </div>
      ) : (
        <div className="space-y-4">
          {loadError && <p className="text-sm text-destructive">{tc("errorGeneric")}</p>}
          {!view && !loadError && <PageLoading cards={2} />}
          {view && (
            <>
              <SectionCard title={t("chargesTitle")}>
                <div className="mb-4 flex items-center gap-2 rounded-xl bg-muted/50 px-4 py-3 text-sm">
                  <Heart className="h-4 w-4 shrink-0 text-primary" />
                  <p className="font-medium">
                    {balance > 0
                      ? t("owesYou", { name: partner, amount: fmt.money(balance) })
                      : balance < 0
                        ? t("youOwe", { name: partner, amount: fmt.money(-balance) })
                        : t("even")}
                  </p>
                </div>
                <p className="mb-2 text-xs text-muted-foreground">{t("chargesNote")}</p>
                <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                  <div>
                    <h4 className="mb-1 text-sm font-semibold">{t("myCharges")}</h4>
                    {view.myShares.charges ? <ChargeList items={myMonth} /> : <p className="py-3 text-sm text-muted-foreground">{t("iDontShareCharges")}</p>}
                  </div>
                  <div>
                    <h4 className="mb-1 text-sm font-semibold">{t("theirCharges", { name: partner })}</h4>
                    {view.partnerShares.charges ? <ChargeList items={theirMonth} owner={partner} /> : <p className="py-3 text-sm text-muted-foreground">{t("notShared", { name: partner })}</p>}
                  </div>
                </div>
              </SectionCard>

              <SectionCard title={t("budgetTitle")}>
                {!bothBudget ? (
                  <p className="text-sm text-muted-foreground">{t("budgetNeedsBoth")}</p>
                ) : (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <label htmlFor="common-budget" className="text-sm font-medium">{t("budgetAmount")}</label>
                      <Input
                        id="common-budget"
                        className="h-8 w-32 text-right"
                        inputMode="decimal"
                        placeholder={t("none")}
                        value={budgetInput ?? (view.commonBudget ? String(view.commonBudget) : "")}
                        onChange={(e) => setBudgetInput(e.target.value)}
                        onBlur={saveBudget}
                        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                      />
                    </div>
                    <p className="text-sm">
                      {t("spentTogether", { amount: fmt.money(spentTogether) })} ·{" "}
                      {te(TEXT_KEY[usage.status], { percent: fmt.percent(usage.percent, 0) })}
                    </p>
                    {usage.status !== "none" && (
                      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                        <div className={`h-full rounded-full ${BAR[usage.status]}`} style={{ width: `${Math.min(100, usage.percent)}%` }} />
                      </div>
                    )}
                  </div>
                )}
              </SectionCard>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <SectionCard title={t("accountsTitle", { name: partner })}>
                  {view.partnerAccounts.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("notShared", { name: partner })}</p>
                  ) : (
                    <div className="space-y-4">
                      {view.partnerAccounts.map((a) => (
                        <div key={a.account.id}>
                          <div className="flex items-center gap-2">
                            <Landmark className="h-4 w-4 text-muted-foreground" />
                            <p className="flex-1 text-sm font-medium">{a.account.name}</p>
                            <p className="text-sm font-semibold tabular-nums">{fmt.money(a.current)}</p>
                          </div>
                          <ul className="mt-1 divide-y divide-border">
                            {[
                              ...a.incomes.map((i) => ({ id: i.id, date: i.date, label: i.source, amount: i.amount })),
                              ...a.expenses.map((e) => ({ id: e.id, date: e.date, label: e.description, amount: -e.amount })),
                            ]
                              .sort((x, y) => y.date.localeCompare(x.date))
                              .slice(0, 8)
                              .map((op) => (
                                <li key={op.id} className="flex items-center gap-3 py-1.5 text-xs">
                                  <span className="w-14 shrink-0 text-muted-foreground">{fmt.dateShort(op.date)}</span>
                                  <span className="min-w-0 flex-1 truncate">{op.label}</span>
                                  <span className={op.amount < 0 ? "text-expense" : "text-income"}>
                                    {fmt.signedMoney(op.amount, op.amount < 0 ? "-" : "+")}
                                  </span>
                                </li>
                              ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  )}
                </SectionCard>

                <SectionCard title={t("goalsTitle", { name: partner })}>
                  {view.partnerGoals.length === 0 ? (
                    <p className="text-sm text-muted-foreground">{t("notShared", { name: partner })}</p>
                  ) : (
                    <ul className="space-y-3">
                      {view.partnerGoals.map((g) => (
                        <li key={g.id}>
                          <div className="flex items-center gap-2 text-sm">
                            <Target className="h-4 w-4 text-muted-foreground" />
                            <span className="flex-1 font-medium">{g.name}</span>
                            <span className="tabular-nums">{fmt.money(g.saved)} / {fmt.money(g.target)}</span>
                          </div>
                          <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                            <div className="h-full rounded-full bg-brand-gold" style={{ width: `${Math.min(100, (g.saved / g.target) * 100)}%` }} />
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </SectionCard>
              </div>

              <CoupleManager />
            </>
          )}
        </div>
      )}
    </>
  );
}
