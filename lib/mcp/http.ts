import { createMcpHandler } from "@modelcontextprotocol/server";

import { resolveAccess } from "./access";
import { mcpResourceUrl } from "./config";
import { rateLimit } from "./rate-limit";
import { buildMcpServer } from "./server";

// ─────────────────────────────────────────────────────────────────────────────
// The MCP endpoint behind a verified access token: checks the access still
// exists (revocation), applies the rate limit, then serves the request. Both
// MCP protocol eras are accepted (2026-07-28 and the 2025 stateless one), so
// older clients keep working. Logs never hold a token nor a bank label.
// ─────────────────────────────────────────────────────────────────────────────

/** Where clients find the protected resource metadata (RFC 9728). */
export function resourceMetadataUrl(): string {
  const url = new URL(mcpResourceUrl());
  return `${url.origin}/.well-known/oauth-protected-resource${url.pathname.replace(/\/$/, "")}`;
}

function jsonRpcError(status: number, message: string, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export async function serveMcp(request: Request, claims: Record<string, unknown>): Promise<Response> {
  const access = await resolveAccess(claims);
  if (!access) {
    return jsonRpcError(401, "This access was revoked or grants nothing. Connect again.", {
      "www-authenticate": `Bearer error="invalid_token", error_description="access revoked", resource_metadata="${resourceMetadataUrl()}"`,
    });
  }
  const wait = rateLimit(`${access.userId}|${access.clientId}`);
  if (wait > 0) return jsonRpcError(429, `Too many requests: retry in ${wait} s.`, { "retry-after": String(wait) });

  const handler = createMcpHandler(() => buildMcpServer(access), {
    legacy: "stateless",
    onerror: (err: Error) => console.error("[mcp] transport error", err.name),
  });
  return handler.fetch(request);
}
