-- L8 : la capacité n'est plus inventée. Assouplissement sans perte de données.
ALTER TABLE "Establishment" ALTER COLUMN "maxGuests" DROP NOT NULL,
ALTER COLUMN "maxGuests" DROP DEFAULT,
ADD COLUMN "archivedAt" TIMESTAMP(3);
