"use client";

import { useSyncExternalStore } from "react";

// true once rendered in the browser, false during SSR and the hydration pass.
// Used by charts (Recharts measures the DOM) without a setState-in-effect.
const subscribe = () => () => {};

export function useMounted(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}
