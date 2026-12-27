-- Empêche deux séjours PENDING/CONFIRMED de se chevaucher sur le même logement.
-- Les bornes "[)" autorisent un départ le jour d’une arrivée.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "Booking"
ADD CONSTRAINT "booking_no_overlap"
EXCLUDE USING gist (
  "establishmentId" WITH =,
  tsrange("startDate", "endDate", '[)') WITH &&
)
WHERE ("status" IN ('PENDING', 'CONFIRMED'));
