-- Reverts 20261217084222_phase4_sharing. Run by hand, AFTER redeploying the
-- phase 3 code:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f prisma/migrations/20261217084222_phase4_sharing/down.sql
-- What is lost: tontines, couple-space links and the "shared" marks on
-- expenses and goals (all created by this phase). Expenses and goals
-- themselves are NOT deleted.

DROP TABLE IF EXISTS "CoupleLink";
DROP TABLE IF EXISTS "Tontine";
DROP TYPE IF EXISTS "CoupleStatus";
ALTER TABLE "Expense" DROP COLUMN IF EXISTS "sharedPercent";
ALTER TABLE "SavingsGoal" DROP COLUMN IF EXISTS "shared";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261217084222_phase4_sharing';
