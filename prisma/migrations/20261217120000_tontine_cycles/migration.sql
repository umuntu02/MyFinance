-- Tontine cycles. Additive only: two new columns with defaults, no data
-- rewritten. Existing tontines get repeat = false (unchanged behaviour); the
-- existing "received" flag still means "pot of cycle 1 received" and is read
-- together with receivedCycles by the app. paidRounds is untouched.

-- AlterTable
ALTER TABLE "Tontine" ADD COLUMN     "receivedCycles" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
ADD COLUMN     "repeat" BOOLEAN NOT NULL DEFAULT false;
