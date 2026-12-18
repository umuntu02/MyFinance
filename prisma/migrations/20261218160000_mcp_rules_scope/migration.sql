-- MCP scope `rules` (create_rule, only with `write`). Data only, no schema
-- change. OAuth clients registered before it (CIMD stores the server's scopes
-- of that time) and the MCP resource (seeded once, insert only) do not list
-- it: a client asking for it would get invalid_scope, and tokens would drop
-- it. Add it where `write` already is. No consent changes: an existing access
-- gets `rules` only after the user ticks it on a new consent page.
UPDATE "oauthClient"
SET "scopes" = array_append("scopes", 'rules')
WHERE 'write' = ANY("scopes") AND NOT ('rules' = ANY("scopes"));

UPDATE "oauthResource"
SET "allowedScopes" = array_append("allowedScopes", 'rules')
WHERE 'write' = ANY("allowedScopes") AND NOT ('rules' = ANY("allowedScopes"));
