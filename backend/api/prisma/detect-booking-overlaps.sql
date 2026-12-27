-- Détecte les chevauchements de réservations actives. Ne modifie aucune ligne.
SELECT
  a.id AS booking_a,
  b.id AS booking_b,
  a."establishmentId",
  a."startDate" AS start_a,
  a."endDate" AS end_a,
  a.status AS status_a,
  b."startDate" AS start_b,
  b."endDate" AS end_b,
  b.status AS status_b
FROM "Booking" a
JOIN "Booking" b
  ON a."establishmentId" = b."establishmentId"
 AND a.id < b.id
 AND a.status IN ('PENDING', 'CONFIRMED')
 AND b.status IN ('PENDING', 'CONFIRMED')
 AND a."startDate" < b."endDate"
 AND a."endDate" > b."startDate"
ORDER BY a."establishmentId", a."startDate", b."startDate";
