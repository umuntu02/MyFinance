import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";
import { auth } from "@/lib/auth";
import { resolveAccess } from "@/lib/mcp/access";
import { listAccesses, revokeAccess } from "@/lib/mcp/accesses";
import { mcpResourceUrl } from "@/lib/mcp/config";
import { rateLimit, resetRateLimits } from "@/lib/mcp/rate-limit";
import { POST } from "@/app/api/mcp/route";
import { createTestUser, removeUsers, type TestUser } from "./helpers/fixtures";
import { consent, createClient, removeClients, seedFinances } from "./helpers/mcp";

// MCP authentication: the /api/mcp route with real JWT access tokens signed by
// the app's Better Auth instance. A token must be valid (signature, issuer,
// audience, expiry) AND its access still consented; revoking in /settings
// cuts it off at once. Fictitious data only, on the *_test database.

let alice: TestUser;
let bob: TestUser;
let clientId: string;
let other: string;

async function issuer(): Promise<string> {
  return (await auth.$context).baseURL;
}

/** An access token as the OAuth provider issues it (JWT, audience = the MCP endpoint). */
async function token(claims: Record<string, unknown>): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const { token } = await auth.api.signJWT({
    body: { payload: { iss: await issuer(), aud: mcpResourceUrl(), iat: now, exp: now + 600, scope: "read", ...claims } },
  });
  return token;
}

async function rpc(bearer: string | null, method: string, params: object = {}): Promise<Response> {
  return POST(
    new Request(mcpResourceUrl(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
}

/** The JSON-RPC result of a response (plain JSON or a single SSE event). */
async function result(res: Response): Promise<{ result?: Record<string, unknown>; error?: { message: string } }> {
  const text = await res.text();
  const data = text.trim().startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5);
  return JSON.parse(data);
}

async function toolNames(bearer: string): Promise<string[]> {
  const res = await rpc(bearer, "tools/list");
  expect(res.status).toBe(200);
  const body = await result(res);
  return (body.result!.tools as { name: string }[]).map((t) => t.name);
}

beforeAll(async () => {
  alice = await createTestUser("mcpauthalice");
  bob = await createTestUser("mcpauthbob");
  await seedFinances(alice);
  clientId = await createClient();
  other = await createClient("Autre assistant");
});

beforeEach(() => resetRateLimits());

afterAll(async () => {
  await removeUsers([alice, bob]);
  await removeClients([clientId, other]);
  await prisma.$disconnect();
});

describe("the /api/mcp route", () => {
  it("answers 401 with the RFC 9728 challenge without a token", async () => {
    const res = await rpc(null, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
  });

  it("lists the read tools and runs one for a consented read access", async () => {
    await consent(alice.id, clientId, ["read", "offline_access"]);
    const bearer = await token({ sub: alice.id, azp: clientId, scope: "read offline_access" });
    expect(await toolNames(bearer)).toEqual(["list_transactions", "get_summary", "list_categories", "list_accounts", "list_recent_changes"]);

    const res = await rpc(bearer, "tools/call", { name: "get_summary", arguments: { from: "2026-12-01", to: "2026-12-31" } });
    const body = await result(res);
    const text = ((body.result!.content as { text: string }[])[0]).text;
    expect(JSON.parse(text)).toMatchObject({ currency: "EUR", income: 3040, expenses: 1010.4 });
  });

  it("shows the write tools to a read+write access, unless MCP_READ_ONLY=true", async () => {
    const c = await createClient();
    try {
      await consent(alice.id, c, ["read", "write"]);
      const bearer = await token({ sub: alice.id, azp: c, scope: "read write" });
      expect(await toolNames(bearer)).toContain("bulk_update_category");
      process.env.MCP_READ_ONLY = "true";
      expect(await toolNames(bearer)).not.toContain("bulk_update_category");
      const res = await rpc(bearer, "tools/call", { name: "undo_change", arguments: { change_id: "x" } });
      const body = await result(res);
      expect(JSON.stringify(body)).toMatch(/FORBIDDEN|not found/i);
    } finally {
      delete process.env.MCP_READ_ONLY;
      await removeClients([c]);
    }
  });

  it("refuses an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    const bearer = await token({ sub: alice.id, azp: clientId, iat: past - 600, exp: past });
    expect((await rpc(bearer, "tools/list")).status).toBe(401);
  });

  it("refuses a token for another audience or issuer, or a forged one", async () => {
    expect((await rpc(await token({ sub: alice.id, azp: clientId, aud: "https://elsewhere.example.test/mcp" }), "tools/list")).status).toBe(401);
    expect((await rpc(await token({ sub: alice.id, azp: clientId, iss: "https://evil.example.test" }), "tools/list")).status).toBe(401);
    const good = await token({ sub: alice.id, azp: clientId });
    const [h, p, s] = good.split(".");
    const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url").toString()), sub: bob.id })).toString("base64url");
    expect((await rpc(`${h}.${forged}.${s}`, "tools/list")).status).toBe(401);
  });

  it("refuses a valid token whose access was revoked, at once", async () => {
    const bearer = await token({ sub: alice.id, azp: clientId });
    expect((await rpc(bearer, "tools/list")).status).toBe(200);
    expect(await revokeAccess(alice.id, clientId)).toBe(true);
    const res = await rpc(bearer, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("refuses a user's token for a client they never consented to", async () => {
    await consent(alice.id, other, ["read"]);
    // Bob never consented to `other`: Alice's consent does not count for him.
    expect((await rpc(await token({ sub: bob.id, azp: other }), "tools/list")).status).toBe(401);
    expect((await rpc(await token({ sub: alice.id, azp: other }), "tools/list")).status).toBe(200);
  });

  it("limits the request rate per access", async () => {
    const bearer = await token({ sub: alice.id, azp: other });
    // The route allows 60 requests a minute per access: use them up.
    for (let i = 0; i < 60; i++) expect(rateLimit(`${alice.id}|${other}`)).toBe(0);
    const res = await rpc(bearer, "tools/list");
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("resolveAccess", () => {
  it("keeps only the token scopes the consent still grants", async () => {
    const c = await createClient();
    try {
      await consent(alice.id, c, ["read"]);
      const access = await resolveAccess({ sub: alice.id, azp: c, scope: "read write" });
      expect(access && [...access.scopes]).toEqual(["read"]);
      expect(await resolveAccess({ sub: alice.id, azp: c, scope: "write" })).toBeNull();
      expect(await resolveAccess({ sub: alice.id, azp: c })).toBeNull();
      await prisma.oauthClient.update({ where: { clientId: c }, data: { disabled: true } });
      expect(await resolveAccess({ sub: alice.id, azp: c, scope: "read" })).toBeNull();
    } finally {
      await removeClients([c]);
    }
  });
});

describe("accesses in /settings", () => {
  it("lists the user's accesses only, and revokes one without touching others", async () => {
    const c = await createClient("Claude fictif");
    try {
      await consent(alice.id, c, ["read", "write", "offline_access"]);
      await consent(bob.id, c, ["read"]);
      const list = await listAccesses(alice.id);
      expect(list.find((x) => x.clientId === c)).toMatchObject({ name: "Claude fictif", scopes: ["read", "write"] });
      expect((await listAccesses(bob.id)).map((x) => x.clientId)).toEqual([c]);
      // Bob revoking leaves Alice's access.
      await revokeAccess(bob.id, c);
      expect(await listAccesses(bob.id)).toEqual([]);
      expect((await listAccesses(alice.id)).some((x) => x.clientId === c)).toBe(true);
    } finally {
      await removeClients([c]);
    }
  });
});
