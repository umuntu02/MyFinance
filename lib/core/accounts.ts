import { serializeAccount } from "@/lib/serialize";
import { prisma } from "@/lib/prisma";
import type { BankAccount } from "@/types";
import type { Db } from "./db";

/** The user's bank accounts, main first then by name, serialised as the app loads them. */
export async function loadAccounts(userId: string, db: Db = prisma): Promise<BankAccount[]> {
  const rows = await db.bankAccount.findMany({ where: { userId }, orderBy: [{ isMain: "desc" }, { name: "asc" }] });
  return rows.map(serializeAccount);
}
