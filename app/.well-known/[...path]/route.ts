import { auth } from "@/lib/auth";

// OAuth discovery documents served at the site root, where MCP clients look
// for them: /.well-known/oauth-protected-resource[/api/mcp] (RFC 9728) and
// /.well-known/oauth-authorization-server/api/auth (RFC 8414). The Better Auth
// MCP plugin answers them; any other path is a 404.
async function serve(request: Request): Promise<Response> {
  return auth.handler(request);
}

export const GET = serve;
export const HEAD = serve;
