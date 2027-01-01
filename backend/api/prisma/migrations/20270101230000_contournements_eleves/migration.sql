-- Prolongation acceptée par le locataire (R9/T5) et trace des confirmations (R2).
ALTER TABLE "Booking" ADD COLUMN "everConfirmedAt" TIMESTAMP(3);
ALTER TABLE "Booking" ADD COLUMN "extensionStartDate" TIMESTAMP(3);
ALTER TABLE "Booking" ADD COLUMN "extensionEndDate" TIMESTAMP(3);
ALTER TABLE "Booking" ADD COLUMN "extensionPriceCents" INTEGER;
ALTER TABLE "Booking" ADD COLUMN "extensionStatus" "PriceProposalStatus" NOT NULL DEFAULT 'NONE';
ALTER TABLE "Booking" ADD COLUMN "extensionTokenHash" TEXT;
ALTER TABLE "Booking" ADD COLUMN "extensionExpiresAt" TIMESTAMP(3);
UPDATE "Booking" SET "everConfirmedAt" = COALESCE("agreedTermsFrozenAt", "updatedAt") WHERE "status" = 'CONFIRMED';
