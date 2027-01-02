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
    // Images HEIF/AVIF/CR3 : la marque peut aussi figurer parmi les marques compatibles.
    const box = Math.min(b.readUInt32BE(0), b.length, 256);
    for (let i = 8; i + 4 <= Math.max(box, 12); i += i === 8 ? 8 : 4) {
      if (/^(hei[cmsx]|hev[cmsx]|mi[af]1|msf1|avi[fs]|crx )/.test(text(i, i + 4))) return null;
    }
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
/** Réencode l’image : orientation appliquée, EXIF, GPS et XMP écartés. */
export async function stripImageMetadata(buf: Buffer): Promise<{ body: Buffer; type: string }> {
  const type = await checkImage(buf);
  try {
    const meta = await sharp(buf).metadata();
    if ((meta.pages ?? 1) > 1) {
      const anim = sharp(buf, { animated: true, limitInputPixels: MAX_IMAGE_PIXELS });
      return { body: await (type === "image/gif" ? anim.gif() : anim.webp({ quality: 90 })).toBuffer(), type: type === "image/gif" ? type : "image/webp" };
    }
    const img = safeSharp(buf).rotate().keepIccProfile();
    const out = type === "image/jpeg" ? img.jpeg({ quality: 90 }) : type === "image/png" ? img.png() : type === "image/webp" ? img.webp({ quality: 90 }) : img.gif();
    return { body: await out.toBuffer(), type };
  } catch {
    throw new AppError("UNSUPPORTED_MEDIA_TYPE", 400);
  }
}
