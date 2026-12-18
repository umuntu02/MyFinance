// ─────────────────────────────────────────────────────────────────────────────
// Local end-to-end check of the MCP server, against a running dev server:
//
//   npm run dev                      (in another terminal)
//   node scripts/mcp-smoke.mjs       (BASE_URL defaults to http://localhost:3000)
//
// It plays an MCP client the way Claude Code does: OAuth 2.1 with PKCE, the
// client registered through its public Client ID Metadata Document (CIMD,
// https://claude.ai/oauth/claude-code-client-metadata, loopback redirect),
// consent, token, refresh, then the official MCP client SDK for every tool.
// A throwaway user with random credentials is created for the run and
// deleted at the end (LOCAL database from .env only; refuses any other host).
// Never prints a token or a bank label.
// ─────────────────────────────────────────────────────────────────────────────
import "dotenv/config";
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const BASE = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const RESOURCE = `${BASE}/api/mcp`;
const CLIENT_ID = "https://claude.ai/oauth/claude-code-client-metadata";
const REDIRECT = "http://localhost:33418/callback";

const dbUrl = new URL(process.env.DATABASE_URL ?? "");
if (!["localhost", "127.0.0.1", "::1"].includes(dbUrl.hostname) || !["localhost", "127.0.0.1"].includes(new URL(BASE).hostname)) {
  console.error("Refusing to run: the smoke test only targets a local server and a local database.");
  process.exit(2);
}

let failures = 0;
function check(label, ok, extra = "") {
  console.log(`${ok ? "✔" : "✘"} ${label}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failures++;
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");
const email = `mcp-smoke-${randomBytes(4).toString("hex")}@example.test`;
const password = b64url(randomBytes(18));
let cookie = "";

function keepCookies(res) {
  const set = res.headers.getSetCookie?.() ?? [];
  const jar = new Map(cookie ? cookie.split("; ").map((c) => c.split(/=(.*)/s).slice(0, 2)) : []);
  for (const c of set) {
    const [pair] = c.split(";");
    const [k, v] = pair.split(/=(.*)/s);
    jar.set(k, v);
  }
  cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function api(path, { method = "GET", body, form, headers = {}, redirect = "manual" } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    redirect,
    headers: {
      origin: BASE,
      ...(cookie ? { cookie } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined,
  });
  keepCookies(res);
  return res;
}

/** Full OAuth authorization (authorize → consent → token) for the given scopes. */
async function authorize(requested, granted) {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(8));
  const q = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    scope: requested,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  // Node's fetch always sends `sec-fetch-mode: cors`, so Better Auth answers
  // with the redirect as JSON ({ redirect, url }) instead of a 302: same target.
  const auth = await api(`/api/auth/oauth2/authorize?${q}`, { headers: { accept: "text/html" } });
  const toConsent = auth.headers.get("location") ?? (await auth.json().catch(() => ({}))).url ?? "";
  check("authorize sends the signed-in user to the consent page", toConsent.includes("/oauth/consent?"), `HTTP ${auth.status}`);
  const consentUrl = new URL(toConsent, BASE);

  const page = await api(consentUrl.pathname + consentUrl.search, { headers: { accept: "text/html" } });
  const html = await page.text();
  check("consent page shows the assistant", page.status === 200 && html.includes("Claude Code"), `HTTP ${page.status}`);
  check("write is unticked by default", !/id="scope-write"[^>]*checked/.test(html));
  if (requested.split(" ").includes("rules")) {
    check("rules is offered, unticked", html.includes('id="scope-rules"') && !/id="scope-rules"[^>]*checked/.test(html));
  }

  const decided = await api("/api/auth/oauth2/consent", {
    method: "POST",
    body: { accept: true, scope: granted, oauth_query: consentUrl.search.slice(1) },
    headers: { accept: "application/json" },
  });
  const decision = await decided.json().catch(() => ({}));
  const back = new URL(decision.url ?? "http://invalid/");
  check("consent returns to the client with a code", decided.status === 200 && back.searchParams.get("state") === state && !!back.searchParams.get("code"), `HTTP ${decided.status}`);

  const tok = await api("/api/auth/oauth2/token", {
    method: "POST",
    form: { grant_type: "authorization_code", code: back.searchParams.get("code") ?? "", redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: verifier, resource: RESOURCE },
    headers: { accept: "application/json" },
  });
  const tokens = await tok.json().catch(() => ({}));
  check("token endpoint issues access + refresh tokens", tok.status === 200 && !!tokens.access_token && !!tokens.refresh_token, `HTTP ${tok.status}, scope "${tokens.scope ?? ""}"`);
  return tokens;
}

async function mcpClient(accessToken) {
  const client = new Client({ name: "mcp-smoke", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(RESOURCE), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } });
  await client.connect(transport);
  return client;
}

async function tool(client, name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content[0].text;
  try {
    return { isError: !!res.isError, data: JSON.parse(text) };
  } catch {
    return { isError: true, data: { error: { code: "NOT_JSON", message: text.slice(0, 300) } } };
  }
}

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
try {
  // 1. Throwaway user (seeded with default categories by the app).
  const signUp = await api("/api/auth/sign-up/email", { method: "POST", body: { name: "MCP smoke", email, password } });
  check("throwaway user created", signUp.status === 200, `HTTP ${signUp.status}`);
  const { rows: [user] } = await db.query(`SELECT id FROM "user" WHERE email = $1`, [email]);
  await db.query(
    `INSERT INTO "Expense" (id, date, description, category, amount, status, "userId", "updatedAt") VALUES
     ($1, CURRENT_DATE, 'CB SMOKE FICTIF', 'Other', 12.5, 'Paid', $3, now()),
     ($2, CURRENT_DATE, 'CB SMOKE FICTIF 2', 'Other', 7.5, 'Paid', $3, now())`,
    [`smoke-${randomBytes(4).toString("hex")}`, `smoke-${randomBytes(4).toString("hex")}`, user.id],
  );
  // A categorisation rule of the user's, for list_rules (read only over MCP).
  await db.query(
    `INSERT INTO "CategoryRule" (id, type, keyword, category, "userId", "updatedAt") VALUES ($1, 'expense', 'smoke', 'Other', $2, now())`,
    [`smoke-rule-${randomBytes(4).toString("hex")}`, user.id],
  );

  // 2. Discovery.
  const prm = await (await api("/.well-known/oauth-protected-resource/api/mcp")).json();
  check("protected resource metadata names this endpoint", prm.resource === RESOURCE && prm.scopes_supported?.includes("read"));
  const asm = await (await api("/.well-known/oauth-authorization-server/api/auth")).json();
  check("authorization server supports CIMD and PKCE S256", asm.client_id_metadata_document_supported === true && asm.code_challenge_methods_supported?.includes("S256"));
  const anon = await fetch(RESOURCE, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  check("MCP without a token: 401 + resource_metadata challenge", anon.status === 401 && (anon.headers.get("www-authenticate") ?? "").includes("resource_metadata"));

  // 3. Read-only access.
  const readTokens = await authorize("read write offline_access", "read offline_access");
  const reader = await mcpClient(readTokens.access_token);
  const readTools = (await reader.listTools()).tools.map((t) => t.name);
  check("read access sees the 7 read tools only", JSON.stringify(readTools) === JSON.stringify(["list_transactions", "get_summary", "list_categories", "list_accounts", "list_recent_changes", "list_rules", "list_internal_transfers"]), readTools.join(", "));
  const list = await tool(reader, "list_transactions", { limit: 10 });
  check("list_transactions", !list.isError && list.data.total_matching === 2, `${list.data.total_matching} rows`);
  const summary = await tool(reader, "get_summary");
  check("get_summary", !summary.isError && summary.data.expenses === 20, `expenses ${summary.data.expenses} ${summary.data.currency}`);
  const cats = await tool(reader, "list_categories");
  check("list_categories", !cats.isError && cats.data.categories.length > 0, `${cats.data.categories?.length} categories`);
  const accounts = await tool(reader, "list_accounts");
  check("list_accounts", !accounts.isError && Array.isArray(accounts.data.accounts));
  const changes = await tool(reader, "list_recent_changes");
  check("list_recent_changes", !changes.isError && Array.isArray(changes.data.changes));
  const rulesList = await tool(reader, "list_rules");
  check("list_rules", !rulesList.isError && rulesList.data.rules.some((r) => r.keyword === "smoke" && r.matches === 2), `${rulesList.data.total} rule(s)`);
  const transfers = await tool(reader, "list_internal_transfers");
  check("list_internal_transfers", !transfers.isError && transfers.data.counts.proposed === 0, JSON.stringify(transfers.data.counts));
  // The SDK itself refuses a tool the server did not list; the server refuses it too.
  const forbidden = await tool(reader, "bulk_update_category", { type: "expense", search: "smoke", category: "Shopping" }).catch(() => ({ isError: true }));
  check("a write tool is refused to a read access", forbidden.isError);
  await reader.close();

  // 4. Refresh.
  const refreshed = await api("/api/auth/oauth2/token", {
    method: "POST",
    form: { grant_type: "refresh_token", refresh_token: readTokens.refresh_token, client_id: CLIENT_ID, resource: RESOURCE },
    headers: { accept: "application/json" },
  });
  const fresh = await refreshed.json().catch(() => ({}));
  check("refresh token gives a new access token", refreshed.status === 200 && !!fresh.access_token);

  // 5. Revocation (what /settings does): the consent and tokens go, at once.
  await db.query(`DELETE FROM "oauthConsent" WHERE "userId" = $1 AND "clientId" = $2`, [user.id, CLIENT_ID]);
  await db.query(`DELETE FROM "oauthRefreshToken" WHERE "userId" = $1 AND "clientId" = $2`, [user.id, CLIENT_ID]);
  const revoked = await fetch(RESOURCE, {
    method: "POST",
    headers: { authorization: `Bearer ${fresh.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  check("revoked access is refused at once (401)", revoked.status === 401);
  const reRefresh = await api("/api/auth/oauth2/token", {
    method: "POST",
    form: { grant_type: "refresh_token", refresh_token: fresh.refresh_token ?? readTokens.refresh_token, client_id: CLIENT_ID, resource: RESOURCE },
    headers: { accept: "application/json" },
  });
  check("revoked access cannot refresh", reRefresh.status >= 400, `HTTP ${reRefresh.status}`);

  // 6. Read + write access.
  // The client asks for every scope; the user ticks Write but not Rules.
  const writeTokens = await authorize("read write rules offline_access", "read write offline_access");
  const writer = await mcpClient(writeTokens.access_token);
  const writeTools = (await writer.listTools()).tools.map((t) => t.name);
  check("read+write access also sees the write tools", writeTools.includes("bulk_update_category") && writeTools.includes("undo_change"), writeTools.join(", "));
  check("without the rules scope, no create_rule", !writeTools.includes("create_rule"));
  if (writeTools.includes("bulk_update_category")) {
    const preview = await tool(writer, "bulk_update_category", { type: "expense", search: "smoke fictif", category: "Shopping" });
    check("bulk_update_category preview (dry_run)", !preview.isError && preview.data.count === 2 && !!preview.data.preview_token, `${preview.data.count} rows${preview.isError ? ` ${JSON.stringify(preview.data).slice(0, 300)}` : ""}`);
    const applied = await tool(writer, "bulk_update_category", { type: "expense", search: "smoke fictif", category: "Shopping", dry_run: false, preview_token: preview.data.preview_token });
    check("bulk_update_category applied", !applied.isError && applied.data.updated === 2 && !!applied.data.change_id);
    const after = await tool(writer, "list_transactions", { category: "Shopping" });
    check("rows now in the new category", after.data.total_matching === 2);
    const undo = await tool(writer, "undo_change", { change_id: applied.data.change_id });
    check("undo_change puts them back", !undo.isError && undo.data.restored === 2);

    // Internal transfers: a fictitious pair between two of the user's accounts.
    await db.query(
      `INSERT INTO "Expense" (id, date, description, category, amount, status, "userId", "updatedAt") VALUES ($1, CURRENT_DATE, 'VIR VERS LIVRET SMOKE', 'Other', 30, 'Paid', $2, now())`,
      [`smoke-out-${user.id}`, user.id],
    );
    await db.query(
      `INSERT INTO "Income" (id, date, source, category, amount, "userId", "updatedAt") VALUES ($1, CURRENT_DATE, 'VIR RECU SMOKE', 'Other', 30, $2, now())`,
      [`smoke-in-${user.id}`, user.id],
    );
    const proposed = await tool(writer, "list_internal_transfers", { status: "proposed" });
    const pair = proposed.data.items?.[0];
    check("the pair is proposed", !proposed.isError && proposed.data.total_matching === 1 && pair?.expense.id === `smoke-out-${user.id}`);
    const confirmed = await tool(writer, "confirm_internal_transfer", { expense_id: pair?.expense.id, income_id: pair?.income.id });
    check("confirm_internal_transfer", !confirmed.isError && confirmed.data.status === "confirmed" && !!confirmed.data.change_id);
    const left = await tool(writer, "list_transactions", { search: "smoke" });
    check("a confirmed transfer leaves the totals", !left.isError && !left.data.items.some((t) => t.id === pair?.expense.id));
    const undoConfirm = await tool(writer, "undo_change", { change_id: confirmed.data.change_id });
    check("undo_change forgets the confirmation", !undoConfirm.isError && undoConfirm.data.restored === 1);
    const rejected = await tool(writer, "reject_internal_transfer", { expense_id: pair?.expense.id, income_id: pair?.income.id });
    check("reject_internal_transfer", !rejected.isError && rejected.data.status === "rejected");
    const forgotten = await tool(writer, "undo_internal_transfer", { transfer_id: rejected.data.transfer_id });
    check("undo_internal_transfer", !forgotten.isError && forgotten.data.forgotten_status === "rejected");
    const again = await tool(writer, "list_internal_transfers", { status: "proposed" });
    check("the pair is proposed again", again.data.total_matching === 1);

    // create_rule: a new consent with Rules ticked (the client was registered
    // before the `rules` scope existed: the migration added it). Then refused
    // for a grammar word, previewed, created, undone.
    const rulesTokens = await authorize("read write rules offline_access", "read write rules offline_access");
    const ruler = await mcpClient(rulesTokens.access_token);
    check("token carries the rules scope", (rulesTokens.scope ?? "").split(" ").includes("rules"), `scope "${rulesTokens.scope ?? ""}"`);
    check("with Write and Rules, create_rule is listed", (await ruler.listTools()).tools.some((t) => t.name === "create_rule"));
    const ruleCount = async () => (await db.query(`SELECT count(*)::int AS n FROM "CategoryRule" WHERE "userId" = $1`, [user.id])).rows[0].n;
    const grammar = await tool(ruler, "create_rule", { type: "expense", keyword: "votre", category: "Shopping", dry_run: false });
    check("create_rule refuses a grammar word", grammar.isError && grammar.data.error?.code === "INVALID_KEYWORD");
    const rulePreview = await tool(ruler, "create_rule", { type: "expense", keyword: "Smoke Fictif", category: "Shopping" });
    check("create_rule preview (dry_run) creates nothing", !rulePreview.isError && rulePreview.data.keyword === "smoke fictif" && rulePreview.data.matches === 2 && (await ruleCount()) === 1, `${rulePreview.data.matches} match(es)`);
    const created = await tool(ruler, "create_rule", { type: "expense", keyword: "Smoke Fictif", category: "Shopping", dry_run: false });
    check("create_rule creates the rule", !created.isError && created.data.created === true && !!created.data.change_id && (await ruleCount()) === 2);
    const listed = await tool(ruler, "list_rules");
    check("list_rules shows it", listed.data.rules?.some((r) => r.keyword === "smoke fictif" && r.category === "Shopping"));
    const undoRule = await tool(ruler, "undo_change", { change_id: created.data.change_id });
    check("undo_change deletes the rule", !undoRule.isError && undoRule.data.restored === 1);

    await ruler.close();
    const rules = await ruleCount();
    check("no other categorisation rule was created (only the seeded one)", rules === 1);
  }
  await writer.close();
} catch (err) {
  failures++;
  console.error("✘ smoke test crashed:", err instanceof Error ? err.message : err);
} finally {
  await db.query(`DELETE FROM "user" WHERE email = $1`, [email]);
  await db.end();
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
