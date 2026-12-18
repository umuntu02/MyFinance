import { prisma } from "@/lib/prisma";
import { seedDefaultsForUser } from "@/lib/user-seed";
import type { McpAccess, McpScope } from "@/lib/mcp/access";
import { callTool } from "@/lib/mcp/server";
import type { TestUser } from "./fixtures";

// Helpers for the MCP tests: fictitious finances seeded straight into the
// *_test database, a registered OAuth client with a consent, and a way to
// call a tool and read its JSON answer.

const rand = () => Math.random().toString(36).slice(2, 10);
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);

export type Seeded = {
  main: string;
  livret: string;
  salary: string;
  rent: string;
  groceries: string;
  pending: string;
  transferOut: string;
  transferIn: string;
  dismissedOut: string;
  dismissedIn: string;
};

/**
 * A small month of data for a user (December 2026), with a confirmed internal
 * transfer (left out of totals), a dismissed pair (counted) and a pending
 * expense (listed, not counted). Euro currency, budgets on two categories.
 */
export async function seedFinances(user: TestUser): Promise<Seeded> {
  await seedDefaultsForUser(user.id);
  const userId = user.id;
  await prisma.userPrefs.update({ where: { userId }, data: { currency: "EUR", monthlyBudget: 2000 } });
  await prisma.category.updateMany({ where: { userId, type: "expense", name: "Housing" }, data: { monthlyBudget: 800 } });
  await prisma.category.updateMany({ where: { userId, type: "expense", name: "Food & Dining" }, data: { monthlyBudget: 300 } });

  const main = (await prisma.bankAccount.create({ data: { userId, name: "Compte fictif", isMain: true, balance: 1000, balanceDate: day("2026-11-30") } })).id;
  const livret = (await prisma.bankAccount.create({ data: { userId, name: "Livret fictif", isMain: false, balance: 500, balanceDate: day("2026-11-30") } })).id;

  const inc = (date: string, source: string, category: string, amount: number, accountId?: string) =>
    prisma.income.create({ data: { userId, date: day(date), source, category, amount, accountId } }).then((r) => r.id);
  const exp = (date: string, description: string, category: string, amount: number, extra: { status?: "Paid" | "Pending"; accountId?: string } = {}) =>
    prisma.expense.create({ data: { userId, date: day(date), description, category, amount, ...extra } }).then((r) => r.id);

  const salary = await inc("2026-12-01", "VIR SALAIRE FICTIF", "Salary", 3000);
  const rent = await exp("2026-12-03", "PRLV LOYER FICTIF", "Housing", 850);
  const groceries = await exp("2026-12-05", "CB Carrefour Fictif 05/12", "Food & Dining", 120.4);
  const pending = await exp("2026-12-20", "Facture fictive à payer", "Utilities", 60, { status: "Pending" });
  const transferOut = await exp("2026-12-06", "VIR VERS LIVRET FICTIF", "Other", 200);
  const transferIn = await inc("2026-12-06", "VIR DEPUIS COMPTE FICTIF", "Other", 200, livret);
  const dismissedOut = await exp("2026-12-07", "CB REMBOURSEMENT AMI", "Other", 40);
  const dismissedIn = await inc("2026-12-08", "VIR AMI FICTIF", "Other", 40);
  await exp("2026-11-15", "CB NOVEMBRE FICTIF", "Shopping", 75);
  await prisma.transfer.create({ data: { userId, status: "confirmed", expenseId: transferOut, incomeId: transferIn } });
  await prisma.transfer.create({ data: { userId, status: "dismissed", expenseId: dismissedOut, incomeId: dismissedIn } });

  return { main, livret, salary, rent, groceries, pending, transferOut, transferIn, dismissedOut, dismissedIn };
}

/** A registered OAuth client (an AI assistant). */
export async function createClient(name = "Assistant fictif"): Promise<string> {
  const clientId = `https://assistant-${rand()}.example.test/oauth/metadata`;
  await prisma.oauthClient.create({
    data: {
      id: `client-${rand()}`,
      clientId,
      name,
      redirectUris: ["https://assistant.example.test/callback"],
      scopes: ["read", "write", "rules", "offline_access"],
      tokenEndpointAuthMethod: "none",
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  });
  return clientId;
}

/** The user consents to the client for these scopes. */
export async function consent(userId: string, clientId: string, scopes: string[]): Promise<void> {
  await prisma.oauthConsent.create({
    data: { id: `consent-${rand()}`, userId, clientId, scopes, createdAt: new Date(), updatedAt: new Date() },
  });
}

export async function removeClients(clientIds: string[]) {
  await prisma.oauthClient.deleteMany({ where: { clientId: { in: clientIds } } });
}

export function accessFor(userId: string, clientId: string, scopes: McpScope[] = ["read"]): McpAccess {
  return { userId, clientId, scopes: new Set(scopes) };
}

/** Call a tool and return its parsed JSON answer (or `{ error }` for a tool error). */
export async function call<T = Record<string, unknown>>(access: McpAccess, tool: string, input: unknown = {}): Promise<T> {
  const res = await callTool(access, tool, input);
  return JSON.parse(res.content[0].text) as T;
}
