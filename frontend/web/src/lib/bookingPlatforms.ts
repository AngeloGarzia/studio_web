import { MAIN_BOOKING_PLATFORMS, OTHER_BOOKING_PLATFORMS } from "../../../../backend/api/src/shared/lists";

export { MAIN_BOOKING_PLATFORMS, OTHER_BOOKING_PLATFORMS };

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
