"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { NO_SHARES, parseShares, sharesSchema } from "@/lib/couple";
import { findMyLink, loadCoupleState } from "@/lib/couple-server";
import { accountBalance } from "@/lib/forecast";
import { serializeAccount, serializeExpense, serializeGoal, serializeIncome, toNumber } from "@/lib/serialize";
import type { BankAccount, CoupleShares, CoupleState, Expense, Income, SavingsGoal } from "@/types";
import { requireSessionUser, requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Couple space (phase 4).
//
// - An invitation names the other person by e-mail. The inviter is never told
//   whether an account uses that e-mail (no way to probe who is registered);
//   the invitation simply shows up in that person's app.
// - Before accepting, the invitee chooses what THEY share. Each side can
//   change their choices or end the link at any time.
// - Nothing is visible by default. getCoupleView() is the ONLY way to read the
//   partner's data: it requires an accepted link and returns only what the
//   partner currently shares. No action ever writes the partner's rows.
// ─────────────────────────────────────────────────────────────────────────────

/** Keep only account ids that belong to the user. */
async function ownShares(userId: string, input: unknown): Promise<CoupleShares> {
  const s = sharesSchema.parse(input);
  const owned = await prisma.bankAccount.findMany({
    where: { userId, id: { in: s.accountIds } },
    select: { id: true },
  });
  const ok = new Set(owned.map((a) => a.id));
  return { ...s, accountIds: s.accountIds.filter((id) => ok.has(id)) };
}

async function state(user: { id: string; email: string }): Promise<CoupleState> {
  return loadCoupleState(user.id, user.email);
}

export async function sendInvite(email: string, shares: CoupleShares): Promise<CoupleState> {
  const user = await requireSessionUser();
  const target = z.string().trim().toLowerCase().pipe(z.email()).parse(email);
  if (target === user.email) throw new Error("SELF_INVITE");
  if (await findMyLink(user.id)) throw new Error("ALREADY_LINKED");
  await prisma.coupleLink.create({
    data: {
      inviterId: user.id,
      inviteeEmail: target,
      inviterShares: await ownShares(user.id, shares),
    },
  });
  return state(user);
}

export async function acceptInvite(id: string, shares: CoupleShares): Promise<CoupleState> {
  const user = await requireSessionUser();
  if (await findMyLink(user.id)) throw new Error("ALREADY_LINKED");
  const mine = await ownShares(user.id, shares);
  const { count } = await prisma.coupleLink.updateMany({
    where: {
      id: z.string().min(1).parse(id),
      status: "pending",
      inviteeId: null,
      inviteeEmail: user.email,
      NOT: { inviterId: user.id },
    },
    data: { status: "accepted", inviteeId: user.id, inviteeShares: mine },
  });
  if (count === 0) throw new Error("NOT_FOUND");
  // Other invitations to this e-mail can no longer be accepted: drop them.
  await prisma.coupleLink.deleteMany({ where: { status: "pending", inviteeEmail: user.email, inviteeId: null } });
  return state(user);
}

export async function declineInvite(id: string): Promise<CoupleState> {
  const user = await requireSessionUser();
  await prisma.coupleLink.deleteMany({
    where: { id: z.string().min(1).parse(id), status: "pending", inviteeId: null, inviteeEmail: user.email },
  });
  return state(user);
}

/** Cancel the invitation sent, or leave the couple space. Nothing stays visible. */
export async function leaveCouple(): Promise<CoupleState> {
  const user = await requireSessionUser();
  await prisma.coupleLink.deleteMany({
    where: { OR: [{ inviterId: user.id }, { inviteeId: user.id }] },
  });
  return state(user);
}

export async function updateMyShares(shares: CoupleShares): Promise<CoupleState> {
  const user = await requireSessionUser();
  const link = await findMyLink(user.id);
  if (!link) throw new Error("NOT_FOUND");
  const mine = await ownShares(user.id, shares);
  await prisma.coupleLink.update({
    where: { id: link.id },
    data: link.inviterId === user.id ? { inviterShares: mine } : { inviteeShares: mine },
  });
  return state(user);
}

export async function setCommonBudget(amount: number | null): Promise<CoupleState> {
  const user = await requireSessionUser();
  const value = z.number().finite().nonnegative().max(1e9).nullable().parse(amount);
  const link = await findMyLink(user.id);
  if (!link || link.status !== "accepted") throw new Error("NOT_FOUND");
  await prisma.coupleLink.update({ where: { id: link.id }, data: { commonBudget: value && value > 0 ? value : null } });
  return state(user);
}

export type SharedAccountView = {
  account: BankAccount;
  current: number;
  incomes: Income[];
  expenses: Expense[];
};

export type CoupleView = {
  partnerName: string;
  myShares: CoupleShares;
  partnerShares: CoupleShares;
  commonBudget: number | null;
  /** Partner's shared charges (empty unless the partner shares charges). */
  partnerCharges: Expense[];
  /** The partner's shared accounts, with their operations (latest 200 each). */
  partnerAccounts: SharedAccountView[];
  partnerGoals: SavingsGoal[];
};

const OPS_LIMIT = 200;

/** What the partner shares with the session user — null without an accepted link. */
export async function getCoupleView(): Promise<CoupleView | null> {
  const userId = await requireUserId();
  const link = await findMyLink(userId);
  if (!link || link.status !== "accepted" || !link.inviteeId) return null;

  const iAmInviter = link.inviterId === userId;
  const partnerId = iAmInviter ? link.inviteeId : link.inviterId;
  const partnerName = (iAmInviter ? link.invitee?.name : link.inviter.name) ?? "";
  const myShares = parseShares(iAmInviter ? link.inviterShares : link.inviteeShares);
  const partnerShares = parseShares(iAmInviter ? link.inviteeShares : link.inviterShares) ?? NO_SHARES;

  const [charges, accounts, goals] = await Promise.all([
    partnerShares.charges
      ? prisma.expense.findMany({
          where: { userId: partnerId, sharedPercent: { not: null } },
          orderBy: { date: "desc" },
          take: 1000,
        })
      : [],
    partnerShares.accountIds.length
      ? prisma.bankAccount.findMany({ where: { userId: partnerId, id: { in: partnerShares.accountIds } } })
      : [],
    partnerShares.goals
      ? prisma.savingsGoal.findMany({ where: { userId: partnerId, shared: true }, orderBy: { createdAt: "asc" } })
      : [],
  ]);

  const partnerAccounts: SharedAccountView[] = [];
  for (const a of accounts) {
    // The main account also holds the operations without an account.
    const where = { userId: partnerId, ...(a.isMain ? { OR: [{ accountId: a.id }, { accountId: null }] } : { accountId: a.id }) };
    const account = serializeAccount(a);
    const after = { ...where, date: { gt: a.balanceDate } };
    const [incAfter, expAfter, incomes, expenses] = await Promise.all([
      prisma.income.findMany({ where: after, select: { amount: true, date: true, accountId: true } }),
      prisma.expense.findMany({ where: { ...after, status: "Paid" }, select: { amount: true, date: true, accountId: true } }),
      prisma.income.findMany({ where, orderBy: { date: "desc" }, take: OPS_LIMIT }),
      prisma.expense.findMany({ where, orderBy: { date: "desc" }, take: OPS_LIMIT }),
    ]);
    const asTx = (rows: { amount: unknown; date: Date; accountId: string | null }[]) =>
      rows.map((r) => ({
        id: "",
        date: r.date.toISOString().slice(0, 10),
        amount: toNumber(r.amount as number),
        accountId: r.accountId ?? undefined,
      }));
    const current = accountBalance(
      account,
      asTx(incAfter).map((t) => ({ ...t, source: "", category: "" })),
      asTx(expAfter).map((t) => ({ ...t, description: "", category: "", status: "Paid" as const })),
    );
    partnerAccounts.push({
      account,
      current,
      incomes: incomes.map(serializeIncome),
      expenses: expenses.map(serializeExpense),
    });
  }

  return {
    partnerName,
    myShares,
    partnerShares,
    commonBudget: link.commonBudget != null ? toNumber(link.commonBudget) : null,
    partnerCharges: charges.map(serializeExpense),
    partnerAccounts,
    partnerGoals: goals.map(serializeGoal),
  };
}
