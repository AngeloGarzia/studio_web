-- Drop stored rental contracts: R4 generates the PDF on demand and never keeps it.
DROP TABLE IF EXISTS "RentalContract";

ALTER TABLE "Booking" ADD COLUMN "priceDecisionTokenHash" TEXT;

ALTER TABLE "Establishment"
ADD COLUMN "descriptionEn" TEXT NOT NULL DEFAULT '',
ADD COLUMN "cancellationPolicyEn" TEXT NOT NULL DEFAULT '';

ALTER TABLE "AncillaryFee" ADD COLUMN "labelEn" TEXT NOT NULL DEFAULT '';

ALTER TYPE "SubscriptionStatus" ADD VALUE 'PAID';
