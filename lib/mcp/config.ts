// ─────────────────────────────────────────────────────────────────────────────
// MCP server settings, all from the environment.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * OAuth scopes of the MCP server. `rules` (adding categorisation rules) only
 * counts together with `write`. `offline_access` lets clients refresh.
 */
export const MCP_SCOPES = ["read", "write", "rules", "offline_access"] as const;

/** Scopes the consent page offers (`offline_access` is granted with them). */
export const MCP_USER_SCOPES = ["read", "write", "rules"] as const;

/**
 * The MCP endpoint's public URL, exactly as the user types it in Claude
 * (tokens are audience-bound to it). MCP_RESOURCE_URL overrides the default
 * `<BETTER_AUTH_URL>/api/mcp`.
 */
export function mcpResourceUrl(): string {
  const explicit = process.env.MCP_RESOURCE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const base = (process.env.BETTER_AUTH_URL ?? "http://localhost:3000").trim().replace(/\/+$/, "");
  return `${base}/api/mcp`;
}

/** MCP_READ_ONLY=true turns every write tool off, whatever the scopes. */
export function mcpReadOnly(): boolean {
  return process.env.MCP_READ_ONLY === "true";
}

/** Requests per minute allowed for one OAuth access (user + client). */
export function mcpRateLimitPerMinute(): number {
  const n = Number(process.env.MCP_RATE_LIMIT_PER_MINUTE);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 60;
}
