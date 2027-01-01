-- Ajoute la version anglaise des points publics. Les textes français existants restent inchangés.
ALTER TABLE "SiteSettings" ADD COLUMN "heroPointsEn" TEXT NOT NULL DEFAULT 'Direct bookings with the owner
Phone contact
Contract and lease sent by post
100% human';
