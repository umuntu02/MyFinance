import { prisma } from "@/lib/prisma";
import { parseShares } from "@/lib/couple";
import { toNumber } from "@/lib/serialize";
import type { CoupleState } from "@/types";

// Server-only helpers for the couple space (phase 4). Every function takes the
// SESSION user's id / e-mail, never a client-supplied one.

/** The user's current link: an invitation they sent, or one they accepted. */
export async function findMyLink(userId: string) {
  return prisma.coupleLink.findFirst({
    where: { OR: [{ inviterId: userId }, { inviteeId: userId, status: "accepted" }] },
    include: { inviter: { select: { name: true } }, invitee: { select: { name: true } } },
  });
}

export async function loadCoupleState(userId: string, email: string): Promise<CoupleState> {
  const [link, received] = await Promise.all([
    findMyLink(userId),
    prisma.coupleLink.findMany({
      where: { status: "pending", inviteeEmail: email.trim().toLowerCase(), inviteeId: null, NOT: { inviterId: userId } },
      include: { inviter: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  return {
    link: link
      ? link.inviterId === userId
        ? {
            id: link.id,
            role: "inviter",
            status: link.status,
            inviteeEmail: link.inviteeEmail,
            ...(link.status === "accepted" && link.invitee ? { partnerName: link.invitee.name } : {}),
            myShares: parseShares(link.inviterShares),
            ...(link.commonBudget != null ? { commonBudget: toNumber(link.commonBudget) } : {}),
          }
        : {
            id: link.id,
            role: "invitee",
            status: link.status,
            partnerName: link.inviter.name,
            myShares: parseShares(link.inviteeShares),
            ...(link.commonBudget != null ? { commonBudget: toNumber(link.commonBudget) } : {}),
          }
      : null,
    // While linked, other invitations cannot be accepted: not shown.
    received: link ? [] : received.map((r) => ({ id: r.id, inviterName: r.inviter.name, inviterShares: parseShares(r.inviterShares) })),
  };
}
