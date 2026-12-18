"use server";

import { z } from "zod";

import { listAccesses, revokeAccess, type McpAccessInfo } from "@/lib/mcp/accesses";
import { requireUserId } from "./_session";

// AI assistants (MCP OAuth accesses) of the session user, shown in /settings.

export async function listMcpAccesses(): Promise<McpAccessInfo[]> {
  const userId = await requireUserId();
  return listAccesses(userId);
}

export async function revokeMcpAccess(clientId: string): Promise<{ revoked: boolean }> {
  const userId = await requireUserId();
  return { revoked: await revokeAccess(userId, z.string().min(1).max(2000).parse(clientId)) };
}
