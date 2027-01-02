import sharp from "sharp";
import { sniffFileType } from "./fileSniff.js";
import { AppError } from "./http.js";

export const MAX_IMAGE_PIXELS = 50_000_000;

export const safeSharp = (buf: Buffer) => sharp(buf, { limitInputPixels: MAX_IMAGE_PIXELS });

export function sniffMediaType(b: Buffer): string | null {
  const known = sniffFileType(b);
  if (known) return known.startsWith("image/") ? known : null;
  const text = (from: number, to: number) => b.subarray(from, to).toString("latin1");
  if (text(0, 6) === "GIF87a" || text(0, 6) === "GIF89a") return "image/gif";
  if (b.length >= 4 && b.readUInt32BE(0) === 0x1a45dfa3) return "video/webm";
  if (text(4, 8) === "ftyp") {
    const brand = text(8, 12);
    if (/^(heic|heix|mif1|msf1|avif|avis)/.test(brand)) return null;
    return brand === "qt  " ? "video/quicktime" : "video/mp4";
  }
  if (["moov", "mdat", "wide", "free"].includes(text(4, 8))) return "video/quicktime";
  return null;
}

/** Vérifie la signature et les dimensions réelles d’une image. */
export async function checkImage(buf: Buffer, code = "UNSUPPORTED_MEDIA_TYPE"): Promise<string> {
  const type = sniffMediaType(buf);
  if (!type?.startsWith("image/")) throw new AppError(code, 400);
  let pixels: number;
  try {
    const meta = await sharp(buf, { limitInputPixels: false }).metadata();
    pixels = (meta.width ?? 0) * (meta.height ?? 0);
  } catch {
    throw new AppError(code, 400);
  }
  if (!pixels) throw new AppError(code, 400);
  if (pixels > MAX_IMAGE_PIXELS) throw new AppError(code === "UNSUPPORTED_MEDIA_TYPE" ? "IMAGE_TOO_MANY_PIXELS" : code, 400);
  return type;
}
