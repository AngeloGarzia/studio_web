ALTER TABLE "Establishment" ADD COLUMN "identityRestoreStatus" "PublicationStatus";
DROP TABLE "RevokedSession";
CREATE TABLE "StorageFailure" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "lastError" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StorageFailure_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StorageFailure_createdAt_idx" ON "StorageFailure"("createdAt");
