export const MAIN_BOOKING_PLATFORMS = [
  "Airbnb",
  "Booking.com",
  "Abritel",
  "Vrbo",
  "Expedia",
  "Tripadvisor",
  "Gîtes de France",
  "Leboncoin"
] as const;

export const OTHER_BOOKING_PLATFORMS = [
  "Agoda",
  "Amivac",
  "Belvilla",
  "Casamundo",
  "Clévacances",
  "Cozycozy",
  "Cybevasion",
  "eDreams",
  "FlipKey",
  "Google Voyages",
  "Holidu",
  "HomeToGo",
  "Hotels.com",
  "HousingAnywhere",
  "Interhome",
  "Kayak",
  "Lastminute.com",
  "Le Collectionist",
  "Locasun",
  "Marriott Homes & Villas",
  "Misterb&b",
  "Niumba",
  "Opodo",
  "PAP Vacances",
  "Pierre & Vacances",
  "Plum Guide",
  "Promovacances",
  "Rentalia",
  "Spotahome",
  "Trip.com",
  "TUI",
  "Vacasa",
  "Weekendesk"
] as const;

export type BookingPlatform =
  | (typeof MAIN_BOOKING_PLATFORMS)[number]
  | (typeof OTHER_BOOKING_PLATFORMS)[number];

export const DEFAULT_BOOKING_PLATFORM: BookingPlatform = MAIN_BOOKING_PLATFORMS[0];

export function isBookingPlatform(value: string): value is BookingPlatform {
  return (
    (MAIN_BOOKING_PLATFORMS as readonly string[]).includes(value) ||
    (OTHER_BOOKING_PLATFORMS as readonly string[]).includes(value)
  );
}
