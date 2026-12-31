-- Capacité d’accueil : 2 voyageurs par défaut pour les logements déjà existants.
ALTER TABLE "Establishment" ADD COLUMN "maxGuests" INTEGER NOT NULL DEFAULT 2;

-- Slug public stable. Ajout nullable, backfill, puis contrainte d’unicité.
ALTER TABLE "Establishment" ADD COLUMN "slug" TEXT;

WITH base AS (
  SELECT
    id,
    COALESCE(
      NULLIF(
        trim(both '-' from regexp_replace(
          lower(
            translate(
              "name",
              'ÀÁÂÃÄÅĀĂĄàáâãäåāăąÇĆČçćčÐĎđÈÉÊËĒĔĖĘĚèéêëēĕėęěĜĞĠĢĝğġģÌÍÎÏĨĪĬĮİìíîïĩīĭįıÑŃŅŇñńņňÒÓÔÕÖØŌŎŐòóôõöøōŏőŔŖŘŕŗřŚŜŞŠśŝşšŢŤŦţťŧÙÚÛÜŨŪŬŮŰŲùúûüũūŭůűųŴŵÝŸŶýÿŷŹŻŽźżž',
              'AAAAAAAAAaaaaaaaaaCCCcccDDdEEEEEEEEEEeeeeeeeeeGGGGggggIIIIIIIIIiiiiiiiiiNNNNnnnnOOOOOOOOOoooooooooRRRrrrSSSSssssTTTtttUUUUUUUUUuuuuuuuuuWwYYYyyyZZZzzz'
            )
          ),
          '[^a-z0-9]+',
          '-',
          'g'
        )),
        ''
      ),
      'logement'
    ) AS base
  FROM "Establishment"
),
numbered AS (
  SELECT
    id,
    base,
    row_number() OVER (PARTITION BY base ORDER BY id) AS n
  FROM base
)
UPDATE "Establishment" AS e
SET "slug" = CASE
  WHEN numbered.n = 1 THEN numbered.base
  ELSE numbered.base || '-' || numbered.n::text
END
FROM numbered
WHERE e.id = numbered.id;

UPDATE "Establishment"
SET "slug" = 'logement-' || substr(replace(id, '_', ''), 1, 12)
WHERE "slug" IS NULL OR btrim("slug") = '';

ALTER TABLE "Establishment" ALTER COLUMN "slug" SET NOT NULL;
CREATE UNIQUE INDEX "Establishment_slug_key" ON "Establishment"("slug");
