import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { jwt } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { prisma } from "@/lib/prisma";
import { seedDefaultsForUser } from "@/lib/user-seed";
import { MCP_SCOPES, mcpResourceUrl } from "@/lib/mcp/config";

// ─────────────────────────────────────────────────────────────────────────────
// Better Auth server instance (step 6.2)
//
// - Adapter: Prisma on our existing Postgres DB (lib/prisma.ts) — no new DB.
// - Email + password enabled (Better Auth hashes passwords; never stored plain).
// - BETTER_AUTH_SECRET / BETTER_AUTH_URL are read from the environment.
// - Social providers are added ONLY when OAuth credentials are present in env;
//   none are configured today, so the app ships email + password only.
// ─────────────────────────────────────────────────────────────────────────────

const socialProviders = {
  ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
    ? {
        google: {
          clientId: process.env.GOOGLE_CLIENT_ID,
          clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        },
      }
    : {}),
  ...(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET
    ? {
        github: {
          clientId: process.env.GITHUB_CLIENT_ID,
          clientSecret: process.env.GITHUB_CLIENT_SECRET,
        },
      }
    : {}),
};

export const auth = betterAuth({
  appName: "MyFinance",
  database: prismaAdapter(prisma, {
    provider: "postgresql",
  }),
  emailAndPassword: {
    enabled: true,
  },
  ...(Object.keys(socialProviders).length > 0 ? { socialProviders } : {}),
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          // Brand-new account: seed default categories + preferences only.
          // Demo income/expense data is opt-in (Settings → Load demo data).
          await seedDefaultsForUser(user.id, user.name ?? "");
        },
      },
    },
  },
  // The JWT plugin only signs the MCP access tokens: its own /token route and
  // its session header are not used.
  disabledPaths: ["/token"],
  plugins: [
    jwt({ disableSettingJwtHeader: true }),
    // OAuth 2.1 authorization server for the MCP endpoint (/api/mcp): tokens
    // are audience-bound to it. Scopes `read`, `write` and `rules` (adding
    // categorisation rules, only with `write`); the consent page leaves
    // `write` and `rules` unticked. Clients register through CIMD only (Dynamic
    // Client Registration stays off unless MCP_ALLOW_DCR=true).
    mcp({
      resource: mcpResourceUrl(),
      scopes: [...MCP_SCOPES],
      resources: [{ identifier: mcpResourceUrl(), name: "MyFinance MCP", allowedScopes: [...MCP_SCOPES] }],
      loginPage: "/login",
      consentPage: "/oauth/consent",
      // Every access belongs to a user who consented: no client_credentials.
      grantTypes: ["authorization_code", "refresh_token"],
      // Signed-in users never create, list, read, update or delete OAuth
      // clients: clients come from CIMD (or DCR when MCP_ALLOW_DCR=true).
      // Without this, any account could register a client with a made-up
      // name through /oauth2/create-client and phish other users.
      clientPrivileges: () => false,
      ...(process.env.MCP_ALLOW_DCR === "true"
        ? {
            allowDynamicClientRegistration: true,
            allowUnauthenticatedClientRegistration: true,
            clientRegistrationDefaultApplicationType: "infer" as const,
          }
        : {}),
    }),
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    // nextCookies() must be the LAST plugin so it can set cookies after sign-in /
    // sign-up calls made from Server Actions / route handlers.
    nextCookies(),
  ],
});
