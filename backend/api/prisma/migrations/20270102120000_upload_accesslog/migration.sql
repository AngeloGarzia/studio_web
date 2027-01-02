ALTER TABLE "PortfolioMedia" ADD COLUMN "uploadPending" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "publishOnConfirm" BOOLEAN NOT NULL DEFAULT true;
CREATE INDEX "AccessLog_createdAt_idx" ON "AccessLog"("createdAt");
