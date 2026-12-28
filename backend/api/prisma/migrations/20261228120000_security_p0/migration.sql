-- AlterTable
ALTER TABLE "User" ADD COLUMN "mustSetPassword" BOOLEAN NOT NULL DEFAULT false;

-- Comptes invités par un admin qui n’ont jamais choisi leur mot de passe :
-- jeton encore présent et aucune session invalidée par un changement de mot de passe.
UPDATE "User"
SET "mustSetPassword" = true
WHERE "isGuest" = false
  AND "sessionVersion" = 0
  AND "passwordSetupTokenHash" IS NOT NULL;

-- Appartenances OWNER orphelines après un ancien détachement (le lien Owner a été retiré, pas le membre).
-- Les membres ADMIN sont conservés : leur accès ne dépend pas uniquement de la fiche propriétaire.
DELETE FROM "EstablishmentMember" AS em
USING "User" AS u
WHERE em."userId" = u.id
  AND u.role = 'OWNER'
  AND NOT EXISTS (
    SELECT 1
    FROM "Owner" AS o
    INNER JOIN "EstablishmentOwner" AS eo ON eo."ownerId" = o.id
    WHERE o."userId" = em."userId"
      AND eo."establishmentId" = em."establishmentId"
  );

-- Si l’établissement actif d’un OWNER n’est plus lié, le choix est effacé.
UPDATE "User" AS u
SET "activeEstablishmentId" = NULL
WHERE u.role = 'OWNER'
  AND u."activeEstablishmentId" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "EstablishmentMember" AS em
    WHERE em."userId" = u.id
      AND em."establishmentId" = u."activeEstablishmentId"
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "Owner" AS o
    INNER JOIN "EstablishmentOwner" AS eo ON eo."ownerId" = o.id
    WHERE o."userId" = u.id
      AND eo."establishmentId" = u."activeEstablishmentId"
  );
