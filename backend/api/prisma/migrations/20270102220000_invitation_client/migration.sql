CREATE TYPE "ClientInvitationStatus" AS ENUM ('PENDING_ACCEPTANCE', 'ACCEPTED', 'REFUSED', 'EXPIRED');
CREATE TABLE "ClientInvitation" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "status" "ClientInvitationStatus" NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
    "email" TEXT NOT NULL,
    "mailboxKey" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "residenceAddress" TEXT,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "notes" TEXT,
    "platform" TEXT,
    "tokenHash" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedAt" TIMESTAMP(3),
    "bookingId" TEXT,
    "mailSentAt" TIMESTAMP(3),
    "establishmentId" TEXT NOT NULL,
    CONSTRAINT "ClientInvitation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ClientInvitation_establishmentId_status_createdAt_idx" ON "ClientInvitation"("establishmentId", "status", "createdAt");
CREATE INDEX "ClientInvitation_mailboxKey_createdAt_idx" ON "ClientInvitation"("mailboxKey", "createdAt");
ALTER TABLE "ClientInvitation" ADD CONSTRAINT "ClientInvitation_establishmentId_fkey" FOREIGN KEY ("establishmentId") REFERENCES "Establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
