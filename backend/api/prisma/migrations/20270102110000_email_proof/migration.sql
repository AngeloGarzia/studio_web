CREATE TABLE "EmailProof" (
    "email" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sends" INTEGER NOT NULL DEFAULT 1,
    "windowStart" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EmailProof_pkey" PRIMARY KEY ("email")
);
CREATE INDEX "EmailProof_windowStart_idx" ON "EmailProof"("windowStart");
