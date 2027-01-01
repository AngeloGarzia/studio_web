-- Prix du contrat figé à la confirmation (R4).
ALTER TABLE "Booking" ADD COLUMN "agreedPriceCents" INTEGER;

-- Compteurs hérités d’avant la preuve d’envoi réel (P2/T7).
UPDATE "Establishment" SET "calendarReminderCount" = 0, "calendarReminderAt" = NULL;
UPDATE "OwnerSubscription" SET "reminderCount" = 0, "reminderAt" = NULL;
