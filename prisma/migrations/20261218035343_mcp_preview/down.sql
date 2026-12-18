-- Rollback of 20261218035343_mcp_preview (MCP bulk-change previews).
-- Only pending previews are lost (the assistant must preview again). No
-- financial data is touched. Run before the rollback of 20261218033923_mcp_server.
DROP TABLE IF EXISTS "McpPreview";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261218035343_mcp_preview';
