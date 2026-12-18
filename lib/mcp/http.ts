import { createMcpHandler } from "@modelcontextprotocol/server";

import { resolveAccess } from "./access";
import { mcpRateLimitPerMinute, mcpResourceUrl } from "./config";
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

/**
 * How many JSON-RPC messages the request carries: a 2025-era batch (array)
 * counts each one against the rate limit. Unreadable bodies count as one and
 * are left to the MCP handler to refuse.
 */
async function countCalls(request: Request): Promise<number> {
  try {
    const body: unknown = JSON.parse(await request.clone().text());
    return Array.isArray(body) ? Math.max(1, body.length) : 1;
  } catch {
    return 1;
  }
}

export async function serveMcp(request: Request, claims: Record<string, unknown>): Promise<Response> {
  const access = await resolveAccess(claims);
  if (!access) {
    return jsonRpcError(401, "This access was revoked or grants nothing. Connect again.", {
      "www-authenticate": `Bearer error="invalid_token", error_description="access revoked", resource_metadata="${resourceMetadataUrl()}"`,
    });
  }
  const calls = await countCalls(request);
  const wait = rateLimit(`${access.userId}|${access.clientId}`, Date.now(), mcpRateLimitPerMinute(), calls);
  if (wait === Infinity) return jsonRpcError(429, `This batch holds ${calls} calls, more than the ${mcpRateLimitPerMinute()} allowed per minute. Send fewer.`);
  if (wait > 0) return jsonRpcError(429, `Too many requests: retry in ${wait} s.`, { "retry-after": String(wait) });

  const handler = createMcpHandler(() => buildMcpServer(access), {
    legacy: "stateless",
    onerror: (err: Error) => console.error("[mcp] transport error", err.name),
  });
  return handler.fetch(request);
}
