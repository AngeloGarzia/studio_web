ALTER TABLE "Establishment" ADD COLUMN "unpaidRestoreStatus" "PublicationStatus";
-- L'ancien marqueur était posé sans tenir compte de l'état du bien : il n'est pas fiable.
UPDATE "Establishment" SET "hiddenForUnpaid" = false WHERE "hiddenForUnpaid" = true;
UPDATE "OwnerSubscription" SET "status" = 'FREE', "reminderCount" = 0, "reminderAt" = NULL WHERE "year" <= 2027 AND "status" <> 'FREE';
