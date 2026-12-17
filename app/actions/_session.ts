import { headers } from "next/headers";
import { auth } from "@/lib/auth";

// Derive the current user id from the Better Auth session. EVERY Server Action
// calls this and scopes its queries to the returned id — the client never sends
// a userId. Throws if unauthenticated (Server Actions are reachable by direct
// POST, so this check is mandatory, not just defence behind the proxy).
export async function requireUserId(): Promise<string> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) throw new Error("UNAUTHENTICATED");
  return session.user.id;
}

// Same check, also returning the e-mail (couple-space invitations are matched
// by e-mail) and the display name.
export async function requireSessionUser(): Promise<{ id: string; email: string; name: string }> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) throw new Error("UNAUTHENTICATED");
  return { id: session.user.id, email: session.user.email.trim().toLowerCase(), name: session.user.name };
}
