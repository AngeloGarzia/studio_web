import type { AdminBooking, BookingStatus } from "./api";

type BookingLike = Pick<AdminBooking, "status" | "respondBy" | "everConfirmedAt" | "agreedTermsFrozenAt" | "priceProposalStatus">;

export const BOOKING_STATUS_UI: Record<BookingStatus, { label: string; color: string; badge: string }> = {
  PENDING: { label: "En attente", color: "#f7b801", badge: "bg-sun-200 text-slate-900" },
  CONFIRMED: { label: "Confirmée", color: "#c1121f", badge: "bg-rose-700 text-white" },
  CANCELLED: { label: "Annulée", color: "#94a3b8", badge: "bg-slate-200 text-slate-800" },
  EXPIRED: { label: "Expirée", color: "#c4b5fd", badge: "bg-violet-100 text-violet-900" }
};

/** Une demande dont l’échéance est passée est expirée, même avant le passage du job. */
export function effectiveStatus(b: BookingLike, now = Date.now()): BookingStatus {
  return b.status === "PENDING" && b.respondBy && new Date(b.respondBy).getTime() <= now ? "EXPIRED" : b.status;
}

export function bookingStatusUi(status: string) {
  return BOOKING_STATUS_UI[status as BookingStatus] ?? { label: "Inconnu", color: "#94a3b8", badge: "bg-slate-200 text-slate-800" };
}

/** Miroir de la machine à états de l’API (setStatus, propose, proposePrice, remove). */
export function bookingActions(b: BookingLike) {
  const status = effectiveStatus(b);
  const open = status === "PENDING";
  return {
    confirm: open,
    propose: open && b.priceProposalStatus !== "ACCEPTED",
    cancel: open || status === "CONFIRMED",
    remove: (b.status === "CANCELLED" || b.status === "EXPIRED") && !b.everConfirmedAt && !b.agreedTermsFrozenAt
  };
}
