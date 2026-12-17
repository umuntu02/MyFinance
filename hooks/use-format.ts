"use client";

import { useMemo } from "react";
import { useLocale } from "next-intl";

import { createFormatter, type Formatter } from "@/lib/format";
import { useFinanceStore } from "@/store/useFinanceStore";

// The one way components format money, numbers, percentages and dates: the
// language is the active next-intl locale (the same one the translations use)
// and the currency is the user's preference. Returns a stable object, so it can
// sit in dependency arrays without re-running memos on every render.
export function useFormat(): Formatter {
  const language = useLocale();
  const currency = useFinanceStore((s) => s.prefs.currency);
  return useMemo(() => createFormatter(language, currency), [language, currency]);
}
