-- CreateEnum
CREATE TYPE "QuittanceStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- AlterTable
ALTER TABLE "Quittance" ADD COLUMN "status" "QuittanceStatus" NOT NULL DEFAULT 'SENT';

-- Les nouvelles quittances sont créées en attente d’envoi.
ALTER TABLE "Quittance" ALTER COLUMN "status" SET DEFAULT 'PENDING';
