-- CreateTable
CREATE TABLE "McpPreview" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "type" "CategoryType" NOT NULL,
    "category" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "rows" JSONB NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userId" TEXT NOT NULL,

    CONSTRAINT "McpPreview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "McpPreview_userId_idx" ON "McpPreview"("userId");

-- CreateIndex
CREATE INDEX "McpPreview_expiresAt_idx" ON "McpPreview"("expiresAt");

-- AddForeignKey
ALTER TABLE "McpPreview" ADD CONSTRAINT "McpPreview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
