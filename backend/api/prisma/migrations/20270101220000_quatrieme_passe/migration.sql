-- Gel des conditions contractuelles (R4/T5/R9) et masquage T7 réversible.
ALTER TABLE "Booking" ADD COLUMN "agreedDepositCents" INTEGER;
ALTER TABLE "Booking" ADD COLUMN "agreedDepositReturnDays" INTEGER;
ALTER TABLE "Booking" ADD COLUMN "agreedCancellationPolicy" TEXT;
ALTER TABLE "Booking" ADD COLUMN "agreedCheckInTime" TEXT;
ALTER TABLE "Booking" ADD COLUMN "agreedCheckOutTime" TEXT;
ALTER TABLE "Booking" ADD COLUMN "agreedTermsFrozenAt" TIMESTAMP(3);

ALTER TABLE "Establishment" ADD COLUMN "hiddenForUnpaid" BOOLEAN NOT NULL DEFAULT false;
