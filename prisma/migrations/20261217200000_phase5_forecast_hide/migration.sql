-- AlterTable
ALTER TABLE "UserPrefs" ADD COLUMN     "hideNextMonth" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ForecastHide" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "itemKey" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,

    CONSTRAINT "ForecastHide_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ForecastHide_userId_month_itemKey_key" ON "ForecastHide"("userId", "month", "itemKey");

-- AddForeignKey
ALTER TABLE "ForecastHide" ADD CONSTRAINT "ForecastHide_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

