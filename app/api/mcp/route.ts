import { requireMcpAuth } from "@better-auth/mcp";

import { auth } from "@/lib/auth";
import { mcpResourceUrl } from "@/lib/mcp/config";
import { serveMcp } from "@/lib/mcp/http";

// MCP endpoint (Streamable HTTP, POST only). Every request authenticates
// itself: requireMcpAuth checks the OAuth access token (signature, issuer,
// audience = this endpoint, expiry) and answers 401 with the RFC 9728
// challenge otherwise; serveMcp then checks the access was not revoked.
const handler = requireMcpAuth(auth, (request, claims) => serveMcp(request, claims), {
  resource: mcpResourceUrl(),
  challengeScopes: ["read", "write"],
});

export async function POST(request: Request): Promise<Response> {
  return handler(request);
}
