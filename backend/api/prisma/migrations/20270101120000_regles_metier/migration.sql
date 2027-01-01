-- AlterEnum
ALTER TYPE "BookingStatus" ADD VALUE 'EXPIRED';

-- CreateEnum
CREATE TYPE "PublicationStatus" AS ENUM ('DRAFT', 'PENDING_REVIEW', 'PUBLISHED', 'PENDING_WITHDRAWAL', 'HIDDEN');
CREATE TYPE "SubscriptionStatus" AS ENUM ('FREE', 'DUE', 'OVERDUE', 'HIDDEN');
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'PUBLISHED', 'REJECTED');
CREATE TYPE "PriceProposalStatus" AS ENUM ('NONE', 'PENDING', 'ACCEPTED', 'REFUSED');

-- User
ALTER TABLE "User" ADD COLUMN "blockedAt" TIMESTAMP(3),
ADD COLUMN "deletionRequestedAt" TIMESTAMP(3);

-- Establishment publication + listing fields
ALTER TABLE "Establishment"
ADD COLUMN "publicationStatus" "PublicationStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN "tourismRegistrationNumber" TEXT,
ADD COLUMN "petsAllowed" BOOLEAN,
ADD COLUMN "smokingAllowed" BOOLEAN,
ADD COLUMN "partiesAllowed" BOOLEAN,
ADD COLUMN "pmrAccessible" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "cancellationPolicy" TEXT NOT NULL DEFAULT '',
ADD COLUMN "depositCents" INTEGER,
ADD COLUMN "depositReturnDays" INTEGER,
ADD COLUMN "calendarUpdatedAt" TIMESTAMP(3),
ADD COLUMN "calendarReminderCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "calendarReminderAt" TIMESTAMP(3);

-- Existing listings keep their public visibility: visible -> PUBLISHED, hidden -> HIDDEN.
UPDATE "Establishment" SET "publicationStatus" = 'PUBLISHED' WHERE "isVisible" = true;
UPDATE "Establishment" SET "publicationStatus" = 'HIDDEN' WHERE "isVisible" = false;
UPDATE "Establishment" SET "calendarUpdatedAt" = CURRENT_TIMESTAMP WHERE "calendarUpdatedAt" IS NULL;

-- New listings start hidden until admin validation.
ALTER TABLE "Establishment" ALTER COLUMN "isVisible" SET DEFAULT false;

-- Owner identity
ALTER TABLE "Owner" ADD COLUMN "identityVerifiedAt" TIMESTAMP(3);

-- Booking workflow
ALTER TABLE "Booking"
ADD COLUMN "guestCount" INTEGER,
ADD COLUMN "capacityOverflowRequested" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "respondBy" TIMESTAMP(3),
ADD COLUMN "reminderSentAt" TIMESTAMP(3),
ADD COLUMN "proposedPriceCents" INTEGER,
ADD COLUMN "priceProposalStatus" "PriceProposalStatus" NOT NULL DEFAULT 'NONE';

UPDATE "Booking" SET "respondBy" = CURRENT_TIMESTAMP + INTERVAL '24 hours' WHERE "status" = 'PENDING' AND "respondBy" IS NULL;

-- OwnerSubscription
CREATE TABLE "OwnerSubscription" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "ownerId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'FREE',
    "reminderCount" INTEGER NOT NULL DEFAULT 0,
    "reminderAt" TIMESTAMP(3),
    CONSTRAINT "OwnerSubscription_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "OwnerSubscription_ownerId_year_key" ON "OwnerSubscription"("ownerId", "year");
ALTER TABLE "OwnerSubscription" ADD CONSTRAINT "OwnerSubscription_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Owner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "OwnerSubscription" ("id", "createdAt", "updatedAt", "ownerId", "year", "status", "reminderCount")
SELECT 'sub2027_' || "id", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, "id", 2027, 'FREE', 0
FROM "Owner";

-- Review
CREATE TABLE "Review" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "rating" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "ownerReply" TEXT,
    "ownerRepliedAt" TIMESTAMP(3),
    "establishmentId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    CONSTRAINT "Review_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Review_bookingId_key" ON "Review"("bookingId");
CREATE INDEX "Review_establishmentId_status_idx" ON "Review"("establishmentId", "status");
ALTER TABLE "Review" ADD CONSTRAINT "Review_establishmentId_fkey" FOREIGN KEY ("establishmentId") REFERENCES "Establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Review" ADD CONSTRAINT "Review_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Review" ADD CONSTRAINT "Review_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- UserReport
CREATE TABLE "UserReport" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "reportedId" TEXT NOT NULL,
    CONSTRAINT "UserReport_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "UserReport" ADD CONSTRAINT "UserReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserReport" ADD CONSTRAINT "UserReport_reportedId_fkey" FOREIGN KEY ("reportedId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ListingReport
CREATE TABLE "ListingReport" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT NOT NULL,
    "ownerContactedAt" TIMESTAMP(3),
    "establishmentId" TEXT NOT NULL,
    CONSTRAINT "ListingReport_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "ListingReport" ADD CONSTRAINT "ListingReport_establishmentId_fkey" FOREIGN KEY ("establishmentId") REFERENCES "Establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ChargeRegularization
CREATE TABLE "ChargeRegularization" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "year" INTEGER NOT NULL,
    "chargesDueCents" INTEGER NOT NULL,
    "chargesPaidCents" INTEGER NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "establishmentId" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    CONSTRAINT "ChargeRegularization_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ChargeRegularization_tenantId_year_key" ON "ChargeRegularization"("tenantId", "year");
ALTER TABLE "ChargeRegularization" ADD CONSTRAINT "ChargeRegularization_establishmentId_fkey" FOREIGN KEY ("establishmentId") REFERENCES "Establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChargeRegularization" ADD CONSTRAINT "ChargeRegularization_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "MonthlyTenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RentalContract
CREATE TABLE "RentalContract" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "bookingId" TEXT NOT NULL,
    "establishmentId" TEXT NOT NULL,
    "pdfBytes" BYTEA NOT NULL,
    CONSTRAINT "RentalContract_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RentalContract_bookingId_key" ON "RentalContract"("bookingId");
ALTER TABLE "RentalContract" ADD CONSTRAINT "RentalContract_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RentalContract" ADD CONSTRAINT "RentalContract_establishmentId_fkey" FOREIGN KEY ("establishmentId") REFERENCES "Establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
