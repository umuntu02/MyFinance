"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { serializeTontine } from "@/lib/serialize";
import type { Tontine } from "@/types";
import { requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Rotating tontines (phase 4). Scoped to the session user.
// ─────────────────────────────────────────────────────────────────────────────

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Invalid date");

const tontineInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    contribution: z.number().finite().positive().max(1e9),
    frequency: z.enum(["weekly", "monthly"]),
    startDate: dateString,
    participants: z.array(z.string().trim().min(1).max(60)).min(2).max(60),
    myTurn: z.number().int().min(1),
  })
  .refine((t) => t.myTurn <= t.participants.length, { message: "INVALID_TURN", path: ["myTurn"] });

export type TontineInput = z.infer<typeof tontineInput>;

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
  // Rounds that no longer exist (fewer participants) are dropped.
  const paidRounds = existing.paidRounds.filter((r) => r <= data.participants.length);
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

/** Mark one of the user's contributions as paid or not. */
export async function setRoundPaid(id: string, round: number, paid: boolean): Promise<Tontine> {
  const userId = await requireUserId();
  const r = z.number().int().min(1).max(60).parse(round);
  const t = await prisma.tontine.findFirst({ where: { id, userId } });
  if (!t) throw new Error("NOT_FOUND");
  const set = new Set(t.paidRounds.filter((x) => x !== r));
  if (z.boolean().parse(paid)) set.add(r);
  await prisma.tontine.updateMany({ where: { id, userId }, data: { paidRounds: [...set].sort((a, b) => a - b) } });
  return serializeTontine(await prisma.tontine.findFirstOrThrow({ where: { id, userId } }));
}

/** Mark the user's pot as received or not. */
export async function setPotReceived(id: string, received: boolean): Promise<Tontine> {
  const userId = await requireUserId();
  const { count } = await prisma.tontine.updateMany({ where: { id, userId }, data: { received: z.boolean().parse(received) } });
  if (count === 0) throw new Error("NOT_FOUND");
  return serializeTontine(await prisma.tontine.findFirstOrThrow({ where: { id, userId } }));
}
