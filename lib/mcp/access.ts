import { prisma } from "@/lib/prisma";

// ─────────────────────────────────────────────────────────────────────────────
// What a verified MCP access token may do. requireMcpAuth has already checked
// its signature, issuer, audience (this MCP endpoint) and expiry. The access
// tokens are JWTs, which cannot be revoked once issued, so every request also
// checks in the database that the user's consent to this client still exists:
// revoking an access in /settings deletes the consent and takes effect at once.
// The scopes are those of the token that the consent still grants; `rules`
// (create_rule) only counts together with `write`.
// ─────────────────────────────────────────────────────────────────────────────

export type McpScope = "read" | "write" | "rules";

export type McpAccess = {
  userId: string;
  clientId: string;
  scopes: ReadonlySet<McpScope>;
};

type Claims = { sub?: unknown; azp?: unknown; client_id?: unknown; scope?: unknown };

const scopeList = (v: unknown): string[] => (typeof v === "string" ? v.split(" ").filter(Boolean) : []);

/** The access behind verified token claims, or null when it was revoked or grants nothing. */
export async function resolveAccess(claims: Claims): Promise<McpAccess | null> {
  const userId = typeof claims.sub === "string" ? claims.sub : null;
  const clientId = typeof claims.azp === "string" ? claims.azp : typeof claims.client_id === "string" ? claims.client_id : null;
  if (!userId || !clientId) return null;

  const [client, consents] = await Promise.all([
    prisma.oauthClient.findUnique({ where: { clientId }, select: { disabled: true } }),
    prisma.oauthConsent.findMany({ where: { userId, clientId }, select: { scopes: true } }),
  ]);
  if (!client || client.disabled || consents.length === 0) return null;

  const granted = new Set(consents.flatMap((c) => c.scopes));
  const scopes = new Set<McpScope>();
  for (const s of scopeList(claims.scope)) {
    if ((s === "read" || s === "write" || s === "rules") && granted.has(s)) scopes.add(s);
  }
  if (!scopes.has("write")) scopes.delete("rules");
  // Every tool reads; an access without `read` can do nothing.
  if (!scopes.has("read")) return null;
  return { userId, clientId, scopes };
}
