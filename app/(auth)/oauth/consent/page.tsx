import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";

import { auth } from "@/lib/auth";
import { ConsentForm, ConsentInvalid } from "@/components/oauth/consent-form";

// Consent screen of the MCP OAuth flow: an AI assistant asks to access the
// user's data. The query is the authorization request signed by Better Auth;
// it is verified here before anything is shown. `read` is required, `write`
// is offered unticked.

type Search = Promise<Record<string, string | string[] | undefined>>;

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export default async function ConsentPage({ searchParams }: { searchParams: Search }) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) query.append(key, v);
  }

  const { secret } = await auth.$context;
  if (!query.has("sig") || !(await verifyOAuthQueryParams(query.toString(), secret))) return <ConsentInvalid />;

  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) redirect(`/login?${query.toString()}`);

  const clientId = query.get("client_id") ?? "";
  const client = await auth.api
    .getOAuthClientPublic({ query: { client_id: clientId }, headers: requestHeaders })
    .catch(() => null);
  if (!client) return <ConsentInvalid />;

  const requested = (query.get("scope") ?? "").split(" ").filter(Boolean);
  return (
    <ConsentForm
      clientName={client.client_name || hostOf(clientId) || clientId}
      // Only the CIMD client_id URL is verified (fetched over HTTPS); a
      // client_uri is whatever the client declared, so it is never shown.
      clientHost={hostOf(clientId)}
      redirectHost={hostOf(query.get("redirect_uri"))}
      email={session.user.email}
      requested={requested}
    />
  );
}
