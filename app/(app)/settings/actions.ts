"use server";

import { headers } from "next/headers";

import { auth } from "@/lib/auth";
import { loadDemoDataForUser } from "@/lib/user-seed";
import { getUserData } from "@/lib/data";
import type { FinanceSnapshot } from "@/store/useFinanceStore";

// Inject the lib/seed.ts demo dataset into the CURRENT user's account.
// Auth is re-checked here (never trust the client) before touching the DB.
// Returns the fresh snapshot so the client can re-hydrate the Zustand cache
// without a full page reload.
// Refused (reason "NOT_EMPTY") when the account already holds data: demo data
// is only ever added to an empty account and never replaces real records.
export async function loadDemoDataAction(): Promise<
  { ok: true; data: FinanceSnapshot } | { ok: false; reason?: "NOT_EMPTY" }
> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return { ok: false };

  const loaded = await loadDemoDataForUser(session.user.id);
  if (!loaded) return { ok: false, reason: "NOT_EMPTY" };
  const data = await getUserData();
  return { ok: true, data };
}
