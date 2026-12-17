-- Reverts 20261217140000_phase5_schedule. Run by hand, AFTER redeploying the
-- phase 4 code:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f prisma/migrations/20261217140000_phase5_schedule/down.sql
-- What is lost: scheduled payments (occurrences) and their paid / cancelled
-- marks, the conversion records, and the new settings of recurring payments
-- (usual day, keywords, variable amount, pause, end date, account).
-- Recurring payments, incomes and expenses themselves are NOT deleted.
--
-- IMPORTANT: if the "À payer - …" pending expenses were converted and the
-- conversion was NOT undone in the app first, they no longer exist as
-- expenses. Undo the conversion on /forecast BEFORE running this script, or
-- restore them from the pg_dump taken before the deploy.

DROP TABLE IF EXISTS "LegacyConversion";
DROP TABLE IF EXISTS "Occurrence";
DROP TYPE IF EXISTS "OccurrenceStatus";
DROP TYPE IF EXISTS "PaymentMethod";
ALTER TABLE "Recurring" DROP CONSTRAINT IF EXISTS "Recurring_accountId_fkey";
ALTER TABLE "Recurring"
  DROP COLUMN IF EXISTS "accountId",
  DROP COLUMN IF EXISTS "dayOfMonth",
  DROP COLUMN IF EXISTS "endDate",
  DROP COLUMN IF EXISTS "keywords",
  DROP COLUMN IF EXISTS "paused",
  DROP COLUMN IF EXISTS "variableAmount";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261217140000_phase5_schedule';
