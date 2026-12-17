-- CreateEnum
CREATE TYPE "CoupleStatus" AS ENUM ('pending', 'accepted');

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "sharedPercent" INTEGER;

-- AlterTable
ALTER TABLE "SavingsGoal" ADD COLUMN     "shared" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "Tontine" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contribution" DECIMAL(12,2) NOT NULL,
    "frequency" "RecurringFrequency" NOT NULL,
    "startDate" DATE NOT NULL,
    "participants" JSONB NOT NULL,
    "myTurn" INTEGER NOT NULL,
    "paidRounds" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "received" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "Tontine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CoupleLink" (
    "id" TEXT NOT NULL,
    "status" "CoupleStatus" NOT NULL DEFAULT 'pending',
    "inviteeEmail" TEXT NOT NULL,
    "inviterShares" JSONB NOT NULL,
    "inviteeShares" JSONB,
    "commonBudget" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "inviterId" TEXT NOT NULL,
    "inviteeId" TEXT,

    CONSTRAINT "CoupleLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Tontine_userId_idx" ON "Tontine"("userId");

-- CreateIndex
CREATE INDEX "CoupleLink_inviteeEmail_idx" ON "CoupleLink"("inviteeEmail");

-- CreateIndex
CREATE UNIQUE INDEX "CoupleLink_inviterId_key" ON "CoupleLink"("inviterId");

-- CreateIndex
CREATE UNIQUE INDEX "CoupleLink_inviteeId_key" ON "CoupleLink"("inviteeId");

-- AddForeignKey
ALTER TABLE "Tontine" ADD CONSTRAINT "Tontine_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoupleLink" ADD CONSTRAINT "CoupleLink_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CoupleLink" ADD CONSTRAINT "CoupleLink_inviteeId_fkey" FOREIGN KEY ("inviteeId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
