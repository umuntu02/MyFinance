"use server";

import { z } from "zod";

import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/client";
import { serializeImportProfile } from "@/lib/serialize";
import { mappingSchema } from "@/lib/import-mapping-schema";
import type { ImportProfile } from "@/types";
import { requireUserId } from "./_session";

// ─────────────────────────────────────────────────────────────────────────────
// Import mapping profiles (generic import feature) — per-user, reusable.
//
// A profile is just a named ImportMapping. Saving with an existing name OVERWRITES
// that profile (upsert on the @@unique([userId, name])), so a profile stays
// editable. Strictly userId-scoped: a user can only ever read/write their own.
// ─────────────────────────────────────────────────────────────────────────────

const saveInput = z.object({
  name: z.string().trim().min(1).max(60),
  config: mappingSchema,
});

export type SaveImportProfileInput = z.infer<typeof saveInput>;

export async function saveImportProfile(
  input: SaveImportProfileInput,
): Promise<ImportProfile> {
  const userId = await requireUserId();
  const data = saveInput.parse(input);

  const row = await prisma.importProfile.upsert({
    where: { userId_name: { userId, name: data.name } },
    update: { config: data.config as Prisma.InputJsonValue },
    create: { userId, name: data.name, config: data.config as Prisma.InputJsonValue },
  });
  return serializeImportProfile(row);
}

export async function deleteImportProfile(id: string): Promise<{ ok: true }> {
  const userId = await requireUserId();
  await prisma.importProfile.deleteMany({ where: { id, userId } });
  return { ok: true };
}
