"use client";

import { useTranslations } from "next-intl";
import { useFinanceStore } from "@/store/useFinanceStore";

// Bank account picker for the add / edit dialogs (phase 3). Hidden while the
// user has a single account (or none): everything is then the main account.
// Value "" = main account.
export function AccountSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const accounts = useFinanceStore((s) => s.bankAccounts);
  const tc = useTranslations("common");
  if (accounts.length < 2) return null;
  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium text-muted-foreground" htmlFor="tx-account">{tc("account")}</label>
      <select
        id="tx-account"
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {accounts.map((a) => (
          <option key={a.id} value={a.isMain ? "" : a.id}>{a.name}</option>
        ))}
      </select>
    </div>
  );
}
