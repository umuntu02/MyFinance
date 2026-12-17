"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { serializeTontine } from "@/lib/serialize";
import type { Tontine } from "@/types";
import { requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Rotating tontines (phase 4). Scoped to the session user. Rules and amounts:
// lib/tontine.ts.
// ─────────────────────────────────────────────────────────────────────────────

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date");
/** Rounds and cycles are numbered continuously; same cap as lib/tontine.ts. */
const MAX_ROUND = 5000;

const tontineInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    contribution: z.number().finite().positive().max(1e9),
    frequency: z.enum(["weekly", "monthly"]),
    startDate: dateString,
    participants: z.array(z.string().trim().min(1).max(60)).min(2).max(60),
    myTurn: z.number().int().min(1),
    repeat: z.boolean().default(false),
  })
  .refine((t) => t.myTurn <= t.participants.length, { message: "INVALID_TURN", path: ["myTurn"] });

export type TontineInput = z.input<typeof tontineInput>;

export async function createTontine(input: TontineInput): Promise<Tontine> {
  const userId = await requireUserId();
  const data = tontineInput.parse(input);
  const row = await prisma.tontine.create({
    data: { userId, ...data, startDate: new Date(data.startDate) },
  });
  return serializeTontine(row);
}

export async function updateTontine(id: string, input: TontineInput): Promise<Tontine> {
  const userId = await requireUserId();
  const data = tontineInput.parse(input);
  const existing = await prisma.tontine.findFirst({ where: { id, userId }, select: { paidRounds: true } });
  if (!existing) throw new Error("NOT_FOUND");
  // One-off tontine: rounds that no longer exist (fewer participants) are
  // dropped. Repeating one: every round number still has a date, keep all.
  const paidRounds = data.repeat ? existing.paidRounds : existing.paidRounds.filter((r) => r <= data.participants.length);
  await prisma.tontine.updateMany({
    where: { id, userId },
    data: { ...data, startDate: new Date(data.startDate), paidRounds },
  });
  return serializeTontine(await prisma.tontine.findFirstOrThrow({ where: { id, userId } }));
}

export async function deleteTontine(id: string): Promise<{ ok: true }> {
  const userId = await requireUserId();
  await prisma.tontine.deleteMany({ where: { id: z.string().min(1).parse(id), userId } });
  return { ok: true };
}

/** Mark one of the user's contributions as paid or not (round number, continuous across cycles). */
export async function setRoundPaid(id: string, round: number, paid: boolean): Promise<Tontine> {
  const userId = await requireUserId();
  const r = z.number().int().min(1).max(MAX_ROUND).parse(round);
  const t = await prisma.tontine.findFirst({ where: { id, userId } });
  if (!t) throw new Error("NOT_FOUND");
  const set = new Set(t.paidRounds.filter((x) => x !== r));
  if (z.boolean().parse(paid)) set.add(r);
  await prisma.tontine.updateMany({ where: { id, userId }, data: { paidRounds: [...set].sort((a, b) => a - b) } });
  return serializeTontine(await prisma.tontine.findFirstOrThrow({ where: { id, userId } }));
}

/** Mark the user's pot of one cycle (1 by default) as received or not. */
export async function setPotReceived(id: string, received: boolean, cycle = 1): Promise<Tontine> {
  const userId = await requireUserId();
  const c = z.number().int().min(1).max(MAX_ROUND).parse(cycle);
  const yes = z.boolean().parse(received);
  const t = await prisma.tontine.findFirst({ where: { id, userId } });
  if (!t) throw new Error("NOT_FOUND");
  // `received` alone used to mean cycle 1: read both, write both.
  const set = new Set([...t.receivedCycles, ...(t.received ? [1] : [])].filter((x) => x !== c));
  if (yes) set.add(c);
  await prisma.tontine.updateMany({
    where: { id, userId },
    data: { receivedCycles: [...set].sort((a, b) => a - b), received: set.has(1) },
  });
  return serializeTontine(await prisma.tontine.findFirstOrThrow({ where: { id, userId } }));
}
