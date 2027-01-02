import { prisma } from "../src/infra/db.js";

const ymd = (d: Date | null) => d?.toISOString().slice(0, 10) ?? "";

/** Valeurs qu’un locataire aurait lues avant de décider. */
export async function expectedFor(id: string, kind: "price" | "extension" = "price") {
  const b = await prisma.booking.findUniqueOrThrow({ where: { id }, include: { establishment: true } });
  const terms = { depositCents: b.agreedTermsFrozenAt ? b.agreedDepositCents : b.establishment.depositCents, ancillaryTotalCents: b.ancillaryTotalCents };
  return kind === "price"
    ? { ...terms, priceCents: b.proposedPriceCents, startDate: ymd(b.startDate), endDate: ymd(b.endDate) }
    : { ...terms, priceCents: b.extensionPriceCents, startDate: ymd(b.extensionStartDate), endDate: ymd(b.extensionEndDate) };
}
