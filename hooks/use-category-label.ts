"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";

import { categoryKey } from "@/lib/category-names";

// Display label of a category: translated for the built-in defaults, unchanged
// for anything else. The stored name (the identifier) is never modified.
export function useCategoryLabel(): (name: string) => string {
  const t = useTranslations("categoryNames");
  return useCallback(
    (name: string) => {
      const key = categoryKey(name);
      return key ? t(key) : name;
    },
    [t],
  );
}
