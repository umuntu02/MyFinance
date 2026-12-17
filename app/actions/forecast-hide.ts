"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { getUserData } from "@/lib/data";
import { parisToday } from "@/lib/dates";
import { nextMonth } from "@/lib/schedule";
import type { FinanceSnapshot } from "@/store/useFinanceStore";
import { requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Phase 5.2: hide forecast items of a later month until its 1st (Europe/Paris).
// Display only: the occurrence, pending expense or tontine round is never
// deleted, paid, paused, nor followed by the next month's. The forecast leaves
// a hidden item out of its totals and says how much is not counted
// (lib/forecast). Rows are scoped to the signed-in user.
// ─────────────────────────────────────────────────────────────────────────────

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
// "" = the whole month; otherwise an item key (lib/forecast forecastItemKey).
const key = z.union([
  z.literal(""),
  z.string().max(120).regex(/^(occ|pending):[\w-]+$|^tontine:[\w-]+:(\d+|pot)$/),
]);

/** A month that can be hidden today: after the current one in Paris (one more for a clock ahead of Paris). */
function hideable(m: string): boolean {
  const now = parisToday().slice(0, 7);
  return m > now && m <= nextMonth(nextMonth(now));
}

/** Hide an item (or, with key "", the whole month) until the 1st of `month`. Idempotent. */
export async function hideForecast(monthInput: string, keyInput = ""): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const m = month.parse(monthInput);
  const k = key.parse(keyInput);
  if (!hideable(m)) throw new Error("NOT_HIDEABLE");
  await prisma.forecastHide.upsert({
    where: { userId_month_itemKey: { userId, month: m, itemKey: k } },
    update: {},
    create: { userId, month: m, itemKey: k },
  });
  return getUserData();
}

/** Show it again. Idempotent. */
export async function showForecast(monthInput: string, keyInput = ""): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const m = month.parse(monthInput);
  const k = key.parse(keyInput);
  await prisma.forecastHide.deleteMany({ where: { userId, month: m, itemKey: k } });
  return getUserData();
}

/** The account setting "Always hide next month" (off by default). */
export async function setHideNextMonth(on: boolean): Promise<FinanceSnapshot> {
  const userId = await requireUserId();
  const value = z.boolean().parse(on);
  await prisma.userPrefs.upsert({
    where: { userId },
    update: { hideNextMonth: value },
    create: { userId, hideNextMonth: value },
  });
  return getUserData();
}
