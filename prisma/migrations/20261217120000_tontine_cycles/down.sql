-- Reverts 20261217120000_tontine_cycles. Run by hand, AFTER redeploying the
-- previous code:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f prisma/migrations/20261217120000_tontine_cycles/down.sql
-- What is lost: the "repeat" option and the pots received in cycles 2 and
-- later. Paid rounds and the cycle-1 "received" flag are kept.

ALTER TABLE "Tontine" DROP COLUMN IF EXISTS "repeat";
ALTER TABLE "Tontine" DROP COLUMN IF EXISTS "receivedCycles";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261217120000_tontine_cycles';
