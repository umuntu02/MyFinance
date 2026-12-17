-- Reverts 20261217003332_phase2_automation. Run by hand, BEFORE deploying the
-- previous version of the code:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f prisma/migrations/20261217003332_phase2_automation/down.sql
-- What is lost: the user's categorisation rules and transfer decisions (both
-- created by this phase). Incomes, expenses and categories are NOT touched —
-- the default categories added by the app (Family, Donations…) stay in place.

DROP TABLE IF EXISTS "Transfer";
DROP TABLE IF EXISTS "CategoryRule";
DROP TYPE IF EXISTS "TransferStatus";
ALTER TABLE "UserPrefs" DROP COLUMN IF EXISTS "defaultCategoriesVersion";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261217003332_phase2_automation';
