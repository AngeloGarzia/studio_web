CREATE TABLE "IcalFeed" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "establishmentId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "lastSyncAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    CONSTRAINT "IcalFeed_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "IcalExport" (
    "establishmentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "IcalExport_pkey" PRIMARY KEY ("establishmentId")
);
CREATE TABLE "IcalConflict" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "feedId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "IcalConflict_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "CalendarBlock" ADD COLUMN "icalFeedId" TEXT, ADD COLUMN "icalUid" TEXT;
CREATE UNIQUE INDEX "IcalFeed_establishmentId_url_key" ON "IcalFeed"("establishmentId", "url");
CREATE INDEX "IcalFeed_lastAttemptAt_idx" ON "IcalFeed"("lastAttemptAt");
CREATE UNIQUE INDEX "IcalExport_tokenHash_key" ON "IcalExport"("tokenHash");
CREATE UNIQUE INDEX "IcalConflict_feedId_bookingId_key" ON "IcalConflict"("feedId", "bookingId");
CREATE UNIQUE INDEX "CalendarBlock_icalFeedId_icalUid_key" ON "CalendarBlock"("icalFeedId", "icalUid");
ALTER TABLE "IcalFeed" ADD CONSTRAINT "IcalFeed_establishmentId_fkey" FOREIGN KEY ("establishmentId") REFERENCES "Establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IcalExport" ADD CONSTRAINT "IcalExport_establishmentId_fkey" FOREIGN KEY ("establishmentId") REFERENCES "Establishment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IcalConflict" ADD CONSTRAINT "IcalConflict_feedId_fkey" FOREIGN KEY ("feedId") REFERENCES "IcalFeed"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IcalConflict" ADD CONSTRAINT "IcalConflict_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CalendarBlock" ADD CONSTRAINT "CalendarBlock_icalFeedId_fkey" FOREIGN KEY ("icalFeedId") REFERENCES "IcalFeed"("id") ON DELETE CASCADE ON UPDATE CASCADE;
