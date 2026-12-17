-- Reverts 20261217080005_phase3_forecast. Run by hand, AFTER redeploying the
-- phase 2 code:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -1 -f prisma/migrations/20261217080005_phase3_forecast/down.sql
-- What is lost: bank accounts and their balances, the account of each
-- transaction, recurring-payment decisions and category budgets (all created
-- by this phase). Incomes, expenses and categories themselves are NOT deleted.

ALTER TABLE "Income" DROP CONSTRAINT IF EXISTS "Income_accountId_fkey";
ALTER TABLE "Expense" DROP CONSTRAINT IF EXISTS "Expense_accountId_fkey";
ALTER TABLE "Income" DROP COLUMN IF EXISTS "accountId";
ALTER TABLE "Expense" DROP COLUMN IF EXISTS "accountId";
ALTER TABLE "Category" DROP COLUMN IF EXISTS "monthlyBudget";
DROP TABLE IF EXISTS "Recurring";
DROP TABLE IF EXISTS "BankAccount";
DROP TYPE IF EXISTS "RecurringFrequency";
DROP TYPE IF EXISTS "RecurringStatus";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261217080005_phase3_forecast';
