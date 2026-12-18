-- Rollback of 20261218033923_mcp_server (MCP server: OAuth accesses + MCP change log).
-- Every AI assistant access is lost (they must be authorised again) and the
-- MCP change log is dropped (changes made through MCP can no longer be undone
-- from it). No financial data is touched. Then redeploy the previous version.
DROP TABLE IF EXISTS "McpChange";
DROP TABLE IF EXISTS "oauthClientAssertion";
DROP TABLE IF EXISTS "oauthConsent";
DROP TABLE IF EXISTS "oauthAccessToken";
DROP TABLE IF EXISTS "oauthRefreshToken";
DROP TABLE IF EXISTS "oauthClientResource";
DROP TABLE IF EXISTS "oauthResource";
DROP TABLE IF EXISTS "oauthClient";
DROP TABLE IF EXISTS "jwks";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261218033923_mcp_server';
