"use client";

import { useTranslations } from "next-intl";
import { useFinanceStore } from "@/store/useFinanceStore";
import type { CoupleShares } from "@/types";

// What I share in the couple space (phase 4): the same questions when
// inviting, before accepting, and in the settings. Nothing ticked by default.

function Check({ id, checked, onChange, label, hint }: {
  id: string; checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string;
}) {
  return (
    <label htmlFor={id} className="flex cursor-pointer items-start gap-2.5 text-sm">
      <input id={id} type="checkbox" className="mt-0.5 h-4 w-4 cursor-pointer accent-primary" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </span>
    </label>
  );
}

export function ShareChoices({ value, onChange, idPrefix }: { value: CoupleShares; onChange: (v: CoupleShares) => void; idPrefix: string }) {
  const t = useTranslations("couple");
  const accounts = useFinanceStore((s) => s.bankAccounts);
  const set = (patch: Partial<CoupleShares>) => onChange({ ...value, ...patch });

  return (
    <fieldset className="space-y-3">
      <legend className="mb-2 text-xs font-medium text-muted-foreground">{t("whatIShare")}</legend>
      <Check id={`${idPrefix}-charges`} checked={value.charges} onChange={(v) => set({ charges: v })} label={t("shareCharges")} hint={t("shareChargesHint")} />
      <Check id={`${idPrefix}-budget`} checked={value.budget} onChange={(v) => set({ budget: v })} label={t("shareBudget")} hint={t("shareBudgetHint")} />
      <Check id={`${idPrefix}-goals`} checked={value.goals} onChange={(v) => set({ goals: v })} label={t("shareGoals")} hint={t("shareGoalsHint")} />
      <div>
        <p className="text-sm font-medium">{t("shareAccounts")}</p>
        <p className="mb-1.5 text-xs text-muted-foreground">{t("shareAccountsHint")}</p>
        {accounts.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("noAccounts")}</p>
        ) : (
          <div className="space-y-1.5 pl-1">
            {accounts.map((a) => (
              <Check
                key={a.id}
                id={`${idPrefix}-acc-${a.id}`}
                checked={value.accountIds.includes(a.id)}
                onChange={(v) => set({ accountIds: v ? [...value.accountIds, a.id] : value.accountIds.filter((x) => x !== a.id) })}
                label={a.name}
              />
            ))}
          </div>
        )}
      </div>
    </fieldset>
  );
}

/** Read-only summary of what someone shares. */
export function SharesSummary({ shares }: { shares: CoupleShares }) {
  const t = useTranslations("couple");
  const items = [
    shares.charges && t("shareCharges"),
    shares.budget && t("shareBudget"),
    shares.goals && t("shareGoals"),
    shares.accountIds.length > 0 && t("accountsCount", { count: shares.accountIds.length }),
  ].filter(Boolean) as string[];
  return <p className="text-sm">{items.length ? items.join(" · ") : t("sharesNothing")}</p>;
}
