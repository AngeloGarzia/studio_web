import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { getEnv } from "../config/env.js";

const PREFIX = "enc:v1:";

function key(purpose: string): Buffer {
  const env = getEnv();
  return Buffer.from(hkdfSync("sha256", env.DATA_ENCRYPTION_KEY || env.JWT_SECRET, "balaruc.fr", purpose, 32));
}

export const isSealed = (value: string) => value.startsWith(PREFIX);

/** AES-256-GCM, clé dérivée par usage. */
export function seal(purpose: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(purpose), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

export function unseal(purpose: string, sealed: string): string {
  if (!isSealed(sealed)) throw new Error("SECRET_NOT_SEALED");
  const raw = Buffer.from(sealed.slice(PREFIX.length), "base64");
  const decipher = createDecipheriv("aes-256-gcm", key(purpose), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

export const keyedHash = (purpose: string, value: string) => createHmac("sha256", key(purpose)).update(value).digest("hex");
export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
