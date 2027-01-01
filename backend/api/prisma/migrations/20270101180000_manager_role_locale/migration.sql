-- Ajoute le rôle MANAGER et les locales UI. Aucun compte existant ne change de rôle.
ALTER TYPE "UserRole" ADD VALUE 'MANAGER';

CREATE TYPE "UiLocale" AS ENUM ('fr', 'en');

ALTER TABLE "User" ADD COLUMN "preferredLocale" "UiLocale" NOT NULL DEFAULT 'fr';
ALTER TABLE "Booking" ADD COLUMN "guestLocale" "UiLocale" NOT NULL DEFAULT 'fr';
