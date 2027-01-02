import { prisma } from "../src/infra/db.js";
import { hashEmailCode } from "../src/shared/emailProof.js";
import { normalizeEmail } from "../src/shared/password.js";
import { httpClient } from "./http.js";

/** Demande publique dont l’adresse a déjà reçu son code de confirmation. */
export async function verifiedRequest(body: { email: string } & Record<string, unknown>, client: Pick<ReturnType<typeof httpClient>, "post"> = httpClient()) {
  const email = normalizeEmail(body.email);
  const data = { codeHash: hashEmailCode(email, "123456"), attempts: 0, sends: 1, windowStart: new Date(), expiresAt: new Date(Date.now() + 600_000) };
  await prisma.emailProof.upsert({ where: { email }, create: { email, ...data }, update: data });
  return client.post("/api/public/booking-request").send({ ...body, verificationCode: "123456" });
}
