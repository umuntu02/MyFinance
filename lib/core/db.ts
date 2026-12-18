import type { Prisma } from "@/generated/client";
import { prisma } from "@/lib/prisma";

/** The Prisma client, or a transaction started with `prisma.$transaction`. */
export type Db = typeof prisma | Prisma.TransactionClient;
