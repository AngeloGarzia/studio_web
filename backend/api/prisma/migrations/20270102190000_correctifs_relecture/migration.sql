ALTER TABLE "User" ADD COLUMN "passwordSetupSeed" TEXT,
ADD COLUMN "selfRegistered" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Establishment" ADD COLUMN "restoreVisible" BOOLEAN,
ADD COLUMN "archivedStatus" "PublicationStatus";

ALTER TABLE "IcalFeed" ADD COLUMN "urlHash" TEXT;
CREATE UNIQUE INDEX "IcalFeed_establishmentId_urlHash_key" ON "IcalFeed"("establishmentId", "urlHash");

ALTER TABLE "PortfolioMedia" ADD COLUMN "metadataStripped" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "MailOutbox" ADD COLUMN "payload" TEXT,
ADD COLUMN "idempotencyKey" TEXT;
CREATE UNIQUE INDEX "MailOutbox_idempotencyKey_key" ON "MailOutbox"("idempotencyKey");

CREATE TABLE "MailSent" (
    "key" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MailSent_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "MailSent_sentAt_idx" ON "MailSent"("sentAt");

CREATE TABLE "AuthMailQuota" (
    "key" TEXT NOT NULL,
    "sends" INTEGER NOT NULL DEFAULT 1,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "lastSentAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AuthMailQuota_pkey" PRIMARY KEY ("key")
);
CREATE INDEX "AuthMailQuota_windowStart_idx" ON "AuthMailQuota"("windowStart");

-- Adresses en minuscules, sauf collision entre deux comptes existants.
UPDATE "User" u SET "email" = lower(trim(u."email"))
WHERE u."email" <> lower(trim(u."email"))
  AND NOT EXISTS (SELECT 1 FROM "User" o WHERE o."id" <> u."id" AND lower(trim(o."email")) = lower(trim(u."email")));
