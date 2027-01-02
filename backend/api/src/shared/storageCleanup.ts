import { prisma } from "../infra/db.js";
import type { ObjectStorage } from "../infra/s3.js";
import { mailErrorText } from "../modules/mail/mailOutbox.js";

/** Nettoyage après suppression en base : un échec ne bloque pas, il reste visible de l’admin. */
export async function cleanupObject(storage: Pick<ObjectStorage, "deleteObject">, key: string): Promise<void> {
  try {
    await storage.deleteObject(key);
  } catch (error) {
    const lastError = mailErrorText(error);
    console.error(`[storage] objet orphelin ${key} : ${lastError}`);
    await prisma.storageFailure.create({ data: { key, lastError } }).catch((e: unknown) => {
      console.error(`[storage][alerte] échec non enregistré : ${mailErrorText(e)}`);
    });
  }
}

export function listStorageFailures() {
  return prisma.storageFailure.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
}
