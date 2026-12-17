-- Rollback of 20261217200000_phase5_forecast_hide (phase 5.2: hide next month on the forecast).
-- Only display choices are lost (hidden items reappear, the "always hide next month" setting goes).
-- No financial data is touched. Then redeploy the previous version.
DROP TABLE IF EXISTS "ForecastHide";
ALTER TABLE "UserPrefs" DROP COLUMN IF EXISTS "hideNextMonth";
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261217200000_phase5_forecast_hide';
