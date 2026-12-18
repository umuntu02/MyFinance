-- Rollback of 20261218160000_mcp_rules_scope (MCP scope `rules`). Removes the
-- scope from clients, the MCP resource and consents (create_rule is then
-- unavailable to every assistant). No financial data and no rule is touched.
UPDATE "oauthClient" SET "scopes" = array_remove("scopes", 'rules') WHERE 'rules' = ANY("scopes");
UPDATE "oauthResource" SET "allowedScopes" = array_remove("allowedScopes", 'rules') WHERE 'rules' = ANY("allowedScopes");
UPDATE "oauthConsent" SET "scopes" = array_remove("scopes", 'rules') WHERE 'rules' = ANY("scopes");
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261218160000_mcp_rules_scope';
