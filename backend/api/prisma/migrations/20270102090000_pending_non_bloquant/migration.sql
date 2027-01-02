-- PENDING non bloquante (décision Alouer, 2 janvier 2027) : seules les
-- réservations CONFIRMED s'excluent mutuellement (R7 à la confirmation).
-- Plusieurs demandes PENDING peuvent coexister sur les mêmes dates.
ALTER TABLE "Booking" DROP CONSTRAINT "booking_no_overlap";

ALTER TABLE "Booking"
ADD CONSTRAINT "booking_no_overlap"
EXCLUDE USING gist (
  "establishmentId" WITH =,
  tsrange("startDate", "endDate", '[)') WITH &&
)
WHERE ("status" = 'CONFIRMED');
