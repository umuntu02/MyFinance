import { prisma } from "@/lib/prisma";

// ─────────────────────────────────────────────────────────────────────────────
// The AI assistants a user allowed (one per OAuth client with a consent), and
// their revocation. Revoking deletes the consent — MCP requests are refused
// from the next one on (lib/mcp/access.ts) — and the user's tokens for that
// client, so it can neither refresh nor reuse a stored token. The client
// itself stays: it is shared by every user of that assistant.
// ─────────────────────────────────────────────────────────────────────────────

export type McpAccessInfo = {
  clientId: string;
  name: string;
  host: string | null;
  scopes: ("read" | "write" | "rules")[];
  since: string; // ISO
};

function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export async function listAccesses(userId: string): Promise<McpAccessInfo[]> {
  const consents = await prisma.oauthConsent.findMany({
    where: { userId },
    select: { clientId: true, scopes: true, createdAt: true, client: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
  });
  const byClient = new Map<string, McpAccessInfo>();
  for (const c of consents) {
    const prev = byClient.get(c.clientId);
    const scopes = new Set([...(prev?.scopes ?? []), ...c.scopes.filter((s): s is "read" | "write" | "rules" => s === "read" || s === "write" || s === "rules")]);
    byClient.set(c.clientId, {
      clientId: c.clientId,
      name: c.client.name || hostOf(c.clientId) || c.clientId,
      // Only the CIMD client_id URL is verified; the declared uri is not shown.
      host: hostOf(c.clientId),
      scopes: (["read", "write", "rules"] as const).filter((s) => scopes.has(s) && (s !== "rules" || scopes.has("write"))),
      since: (prev?.since ?? c.createdAt?.toISOString()) ?? new Date(0).toISOString(),
    });
  }
  return [...byClient.values()];
}

/** Revoke the user's access for one client. Returns whether there was one. */
export async function revokeAccess(userId: string, clientId: string): Promise<boolean> {
  const [consents] = await prisma.$transaction([
    prisma.oauthConsent.deleteMany({ where: { userId, clientId } }),
    prisma.oauthAccessToken.deleteMany({ where: { userId, clientId } }),
    prisma.oauthRefreshToken.deleteMany({ where: { userId, clientId } }),
  ]);
  return consents.count > 0;
}
