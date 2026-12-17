import { prisma } from "@/lib/prisma";

// Resolve a bank account id sent by the client (phase 3). It must belong to
// the session user, otherwise UNKNOWN_ACCOUNT. The main account is stored as
// NULL (transactions without an account belong to it), so there is only one
// way to say "main account". `undefined` means "leave unchanged".
export async function resolveAccountId(
  userId: string,
  accountId: string | null | undefined,
): Promise<string | null | undefined> {
  if (accountId === undefined) return undefined;
  if (accountId === null || accountId === "") return null;
  const account = await prisma.bankAccount.findFirst({ where: { id: accountId, userId }, select: { isMain: true } });
  if (!account) throw new Error("UNKNOWN_ACCOUNT");
  return account.isMain ? null : accountId;
}
