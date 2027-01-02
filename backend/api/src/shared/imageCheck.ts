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
    // Liste blanche vidéo, toutes marques : une marque image (HEIF/AVIF/CR3…)
    // ou inconnue, majeure ou compatible, n'est jamais une vidéo.
    const VIDEO_BRANDS = new Set([
      "qt  ", "isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9",
      "mp41", "mp42", "mp4v", "avc1", "avc3", "hvc1", "hev1", "dvh1", "dvhe",
      "av01", "vp08", "vp09", "dash", "dsms", "dsdh", "msdh", "msix",
      "cmfc", "cmfs", "cmf2", "cmfl", "cmfh", "piff", "M4V ", "M4P ",
      "3gp4", "3gp5", "3gp6", "3gp7", "3g2a", "3g2b", "F4V ", "f4v ", "kddi", "mmp4"
    ]);
    if (b.length < 16) return null;
    const declared = b.readUInt32BE(0);
    const header = declared === 1 ? 16 : 8;
    if (declared === 1 && b.length < 24) return null;
    const size = declared === 0 ? b.length : declared === 1 ? Number(b.readBigUInt64BE(8)) : declared;
    if (!Number.isSafeInteger(size) || size < header + 8 || size > b.length || size > 4096) return null;
    if ((size - header - 8) % 4 !== 0) return null;
    const major = text(header, header + 4);
    if (!VIDEO_BRANDS.has(major)) return null;
    for (let i = header + 8; i + 4 <= size; i += 4) {
      if (!VIDEO_BRANDS.has(text(i, i + 4))) return null;
    }
    return major === "qt  " ? "video/quicktime" : "video/mp4";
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
