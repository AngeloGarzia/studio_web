import type { Prisma } from "@prisma/client";

/** Verrou transactionnel par logement, partagé par réservations et blocages. */
export async function lockLodging(tx: Prisma.TransactionClient, establishmentId: string): Promise<void> {
  const key = `booking:${establishmentId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

export function isExclusionViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const row = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (row.code === "23P01" || row.meta?.code === "23P01") return true;
  const message = typeof row.message === "string" ? row.message : "";
  return message.includes("23P01") || message.includes("booking_no_overlap");
}
