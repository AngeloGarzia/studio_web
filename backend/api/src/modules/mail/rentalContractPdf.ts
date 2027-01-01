import PDFDocument from "pdfkit";
import { formatEuro } from "../../shared/eurosFr.js";

export type RentalContractInput = {
  lodgingName: string;
  lodgingAddress: string;
  ownerName: string;
  guestName: string;
  guestEmail: string;
  startDate: string;
  endDate: string;
  guestCount: number | null;
  agreedRentCents: number | null;
  depositCents: number | null;
  depositReturnDays: number | null;
  cancellationPolicy: string;
  checkInTime: string | null;
  checkOutTime: string | null;
};

export function renderRentalContractPdf(input: RentalContractInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48 });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    doc.fontSize(18).text("Contrat de location saisonnière", { align: "center" });
    doc.moveDown();
    doc.fontSize(11).text(
      "Ce document est rédigé par balaruc.fr pour mise en relation. Il est signé hors application, directement entre le locataire et le propriétaire. Aucun paiement n’est perçu par la plateforme."
    );
    doc.moveDown();
    doc.fontSize(12).text(`Logement : ${input.lodgingName}`);
    if (input.lodgingAddress) doc.text(`Adresse : ${input.lodgingAddress}`);
    doc.text(`Propriétaire : ${input.ownerName || "—"}`);
    doc.text(`Locataire : ${input.guestName || "—"} (${input.guestEmail})`);
    doc.text(`Séjour : du ${input.startDate} au ${input.endDate}`);
    if (input.guestCount) doc.text(`Voyageurs : ${input.guestCount}`);
    if (input.agreedRentCents != null) {
      doc.text(`Loyer convenu (paiements directement au propriétaire) : ${formatEuro(input.agreedRentCents)}`);
    } else {
      doc.text("Loyer convenu : à confirmer entre les parties.");
    }
    if (input.depositCents != null) {
      doc.text(`Caution : ${formatEuro(input.depositCents)}`);
      if (input.depositReturnDays != null) {
        doc.text(`Délai de restitution de la caution : ${input.depositReturnDays} jours`);
      }
    }
    if (input.checkInTime) doc.text(`Arrivée : ${input.checkInTime}`);
    if (input.checkOutTime) doc.text(`Départ : ${input.checkOutTime}`);
    doc.moveDown();
    doc.fontSize(12).text("Conditions d’annulation");
    doc.fontSize(11).text(input.cancellationPolicy.trim() || "Fixées par le propriétaire et communiquées sur la fiche.");
    doc.moveDown();
    doc.text("Acompte, solde et caution sont versés directement au propriétaire.");
    doc.moveDown(2);
    doc.text("Signature du propriétaire : ______________________________");
    doc.moveDown();
    doc.text("Signature du locataire : ______________________________");
    doc.end();
  });
}
