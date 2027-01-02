import { cleanupObject } from "../../shared/storageCleanup.js";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { ObjectStorage } from "../../infra/s3.js";
import { AppError } from "../../shared/http.js";
import { checkImage, safeSharp, sniffMediaType, stripImageMetadata } from "../../shared/imageCheck.js";
import {
  ALLOWED_CONTENT_TYPES,
  PORTFOLIO_IMAGE_MAX_BYTES,
  PORTFOLIO_VIDEO_MAX_BYTES,
  type UpdatePortfolioBody,
  type UploadPortfolioBody
} from "./portfolio.dto.js";
import type { PortfolioRepository } from "./portfolio.repository.js";

const REFUSED_MS = 60 * 60_000;

async function streamToBuffer(body: unknown, maxBytes = PORTFOLIO_IMAGE_MAX_BYTES): Promise<Buffer> {
  if (!body) return Buffer.from([]);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += part.length;
    if (size > maxBytes) throw new AppError("FILE_TOO_LARGE", 400);
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

async function makeThumb(buf: Buffer) {
  await checkImage(buf);
  return safeSharp(buf).rotate().resize(360, 240, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
}

/** Vue HTTP sans clés S3 / chemins stockage (jamais exposés au frontend). */
function toMediaDto(m: {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  title: string | null;
  type: string;
  publicUrl: string | null;
  order: number;
  isPublished: boolean;
  thumbS3Key: string | null;
}) {
  return {
    id: m.id,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    title: m.title,
    type: m.type,
    publicUrl: m.publicUrl,
    order: m.order,
    isPublished: m.isPublished,
    thumbUrl: m.thumbS3Key ? `/api/public/media/${m.id}?variant=thumb` : null,
    url: `/api/public/media/${m.id}`
  };
}

export class PortfolioService {
  constructor(
    private readonly media: PortfolioRepository,
    private readonly storage: ObjectStorage
  ) {}

  async listPublic() {
    const { requirePublicLodging } = await import("../../shared/publicLodging.js");
    try {
      await requirePublicLodging();
    } catch {
      return [];
    }
    const rows = await this.media.findPublishedOrdered();
    return rows.map(toMediaDto);
  }

  async listAdmin() {
    const rows = await this.media.findAllOrdered();
    return rows.map(toMediaDto);
  }

  async getPublicStream(id: string, variant?: string) {
    const media = await this.media.findPublishedById(id);
    if (!media) throw new AppError("NOT_FOUND", 404);
    const key = variant === "thumb" && media.thumbS3Key ? media.thumbS3Key : media.s3Key;
    const legacy = media.type !== "video" && !media.metadataStripped && key === media.s3Key;
    const slot = `${media.id}:${key}`;
    if (legacy && (this.refused.get(slot) ?? 0) > Date.now()) throw new AppError("NOT_FOUND", 404);
    let obj: Awaited<ReturnType<ObjectStorage["getObjectStream"]>>;
    try {
      obj = await this.storage.getObjectStream(key);
    } catch {
      throw new AppError("NOT_FOUND", 404);
    }
    if (!legacy) return obj;
    // Photo antérieure au nettoyage : traitée une fois, à la première lecture.
    let job = this.stripping.get(slot);
    if (job) (obj.Body as { destroy?: () => void } | undefined)?.destroy?.();
    else {
      job = this.stripLegacy(media.id, key, slot, obj).finally(() => this.stripping.delete(slot));
      this.stripping.set(slot, job);
    }
    const done = await job;
    return { ContentType: done.type, Body: Readable.from([done.body]) };
  }

  private readonly stripping = new Map<string, Promise<{ body: Buffer; type: string }>>();
  /** Images impossibles à nettoyer : 404 mémorisé, sans relire le stockage. */
  private readonly refused = new Map<string, number>();

  private refuse(id: string, slot: string, ms = REFUSED_MS): never {
    console.error(`[media] image non servie, nettoyage impossible ${id}`);
    if (this.refused.size >= 5000) this.refused.delete(this.refused.keys().next().value!);
    this.refused.set(slot, Date.now() + ms);
    throw new AppError("NOT_FOUND", 404);
  }

  private async stripLegacy(id: string, key: string, slot: string, obj: { Body?: unknown }) {
    const raw = await streamToBuffer(obj.Body, PORTFOLIO_VIDEO_MAX_BYTES).catch((e) =>
      this.refuse(id, slot, e instanceof AppError ? REFUSED_MS : 60_000)
    );
    // Format inconnu (HEIC, AVIF, TIFF…) : jamais servi brut.
    const clean = await stripImageMetadata(raw).catch(() => this.refuse(id, slot));
    try {
      await this.storage.putObjectBuffer(key, clean.body, clean.type);
      await this.media.markStripped(id, key);
    } catch {
      console.error(`[media] original nettoyé non enregistré ${id}`);
    }
    return clean;
  }

  async upload(body: UploadPortfolioBody) {
    if (!ALLOWED_CONTENT_TYPES.has(body.contentType) || !body.contentType.startsWith(`${body.type}/`)) throw new AppError("UNSUPPORTED_MEDIA_TYPE", 400);
    const maxBytes = body.type === "video" ? PORTFOLIO_VIDEO_MAX_BYTES : PORTFOLIO_IMAGE_MAX_BYTES;
    if (body.byteSize > maxBytes) throw new AppError("FILE_TOO_LARGE", 400);

    const folder = await this.media.ensureMediaFolder();
    const safeName = body.filename.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 120);
    const s3Key = `${folder}/pending/${randomUUID()}_${safeName}`;

    const created = await this.media.create({
      title: body.title,
      type: body.type,
      s3Key,
      publicUrl: null,
      isPublished: false,
      uploadPending: true,
      publishOnConfirm: body.isPublished ?? true
    });

    try {
      const { uploadUrl } = await this.storage.presignPutObject(s3Key, body.contentType, body.byteSize);
      return { media: toMediaDto(created), uploadUrl };
    } catch (e: unknown) {
      await this.media.delete(created.id).catch(() => {});
      const message = e instanceof Error ? e.message : "S3_ERROR";
      throw new AppError(String(message), 400);
    }
  }

  /** Vérifie le contenu déposé puis le recopie sous une clé que l’URL de dépôt ne peut plus écraser. */
  async confirmUpload(id: string) {
    const media = await this.media.findById(id);
    if (!media) throw new AppError("NOT_FOUND", 404);
    if (!media.uploadPending) return { ok: true as const, media: toMediaDto(media) };
    let obj: Awaited<ReturnType<ObjectStorage["getObjectStream"]>>;
    try {
      obj = await this.storage.getObjectStream(media.s3Key);
    } catch {
      throw new AppError("UPLOAD_MISSING", 409);
    }
    let buf: Buffer;
    let type: string;
    let thumb: Buffer | null = null;
    try {
      buf = await streamToBuffer(obj.Body, media.type === "video" ? PORTFOLIO_VIDEO_MAX_BYTES : PORTFOLIO_IMAGE_MAX_BYTES);
      const real = sniffMediaType(buf);
      if (!real || !real.startsWith(`${media.type}/`)) throw new AppError("UNSUPPORTED_MEDIA_TYPE", 400);
      type = real;
      if (media.type === "image") {
        await checkImage(buf);
        buf = (await stripImageMetadata(buf)).body;
        thumb = await makeThumb(buf).catch(() => {
          throw new AppError("UNSUPPORTED_MEDIA_TYPE", 400);
        });
      }
    } catch (e) {
      await this.delete(id).catch(() => {});
      throw e;
    }
    const folder = await this.media.ensureMediaFolder(media.establishmentId);
    const finalKey = `${folder}/${randomUUID()}_${media.s3Key.split("/").pop()!.split("_").slice(1).join("_")}`;
    await this.storage.putObjectBuffer(finalKey, buf, type);
    const thumbKey = `${folder}/thumbs/${media.id}.jpg`;
    if (thumb) await this.storage.putObjectBuffer(thumbKey, thumb, "image/jpeg");
    const updated = await this.media.update(id, {
      s3Key: finalKey,
      uploadPending: false,
      metadataStripped: media.type === "image",
      isPublished: media.publishOnConfirm,
      ...(thumb ? { thumbS3Key: thumbKey } : {})
    });
    await cleanupObject(this.storage, media.s3Key);
    return { ok: true as const, media: toMediaDto(updated) };
  }

  async generateThumbnail(id: string) {
    const media = await this.media.findById(id);
    if (!media) throw new AppError("NOT_FOUND", 404);
    if (media.type !== "image") throw new AppError("NOT_AN_IMAGE", 400);
    if (media.uploadPending) return this.confirmUpload(id);

    try {
      const obj = await this.storage.getObjectStream(media.s3Key);
      const buf = await streamToBuffer(obj.Body);
      const thumb = await makeThumb(buf);

      const folder = await this.media.ensureMediaFolder(media.establishmentId);
      const thumbKey = `${folder}/thumbs/${media.id}.jpg`;
      await this.storage.putObjectBuffer(thumbKey, thumb, "image/jpeg");
      const updated = await this.media.update(media.id, { thumbS3Key: thumbKey });
      return {
        ok: true as const,
        media: toMediaDto(updated)
      };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "THUMBNAIL_FAILED";
      if (e instanceof AppError) throw e;
      throw new AppError(String(message), 400);
    }
  }

  async backfillThumbnails() {
    const targets = await this.media.findImagesMissingThumb();
    let ok = 0;
    let failed = 0;
    const folder = await this.media.ensureMediaFolder();

    for (const t of targets) {
      try {
        const obj = await this.storage.getObjectStream(t.s3Key);
        const buf = await streamToBuffer(obj.Body);
        const thumb = await makeThumb(buf);
        const thumbKey = `${folder}/thumbs/${t.id}.jpg`;
        await this.storage.putObjectBuffer(thumbKey, thumb, "image/jpeg");
        await this.media.update(t.id, { thumbS3Key: thumbKey });
        ok++;
      } catch {
        failed++;
      }
    }

    return { ok: true as const, total: targets.length, generated: ok, failed };
  }

  async update(id: string, body: UpdatePortfolioBody) {
    const media = await this.media.findById(id);
    if (!media) throw new AppError("NOT_FOUND", 404);
    if (media.uploadPending && body.isPublished) throw new AppError("UPLOAD_NOT_CONFIRMED", 409);
    const updated = await this.media.update(id, body);
    return toMediaDto(updated);
  }

  async delete(id: string) {
    const media = await this.media.findById(id);
    if (!media) throw new AppError("NOT_FOUND", 404);
    await this.media.delete(id);
    await cleanupObject(this.storage, media.s3Key);
    if (media.thumbS3Key) await cleanupObject(this.storage, media.thumbS3Key);
    return { ok: true as const };
  }

  /** Place chaque média dans `{mediaFolder}/…` et met à jour les clés en base. */
  async reorganizeFolders() {
    const establishments = await this.media.listEstablishmentsForMedia();
    let moved = 0;
    let skipped = 0;
    let missing = 0;
    const folders: Array<{ establishmentId: string; mediaFolder: string }> = [];

    for (const est of establishments) {
      const folder = await this.media.ensureMediaFolder(est.id);
      folders.push({ establishmentId: est.id, mediaFolder: folder });
      const rows = await this.media.listMediaKeysByEstablishment(est.id);

      for (const row of rows) {
        const fileName = row.s3Key.split("/").pop() || row.s3Key;
        const nextKey = row.s3Key.startsWith(`${folder}/`) ? row.s3Key : `${folder}/${fileName}`;
        let nextThumb = row.thumbS3Key;
        if (row.thumbS3Key && !row.thumbS3Key.startsWith(`${folder}/`)) {
          nextThumb = `${folder}/thumbs/${row.id}.jpg`;
        }

        if (nextKey === row.s3Key && nextThumb === row.thumbS3Key) {
          skipped += 1;
          continue;
        }

        const copied = await this.storage.copyObject(row.s3Key, nextKey);
        if (!copied) {
          missing += 1;
          continue;
        }
        if (row.thumbS3Key && nextThumb && nextThumb !== row.thumbS3Key) {
          const thumbOk = await this.storage.copyObject(row.thumbS3Key, nextThumb);
          if (!thumbOk) nextThumb = row.thumbS3Key;
          else await cleanupObject(this.storage, row.thumbS3Key);
        }
        if (nextKey !== row.s3Key) await cleanupObject(this.storage, row.s3Key);
        // Seul un nettoyage constaté avant la copie vaut pour la nouvelle clé.
        await this.media.updateKeys(row.id, nextKey, nextThumb ?? null, row.metadataStripped || nextKey === row.s3Key);
        moved += 1;
      }
    }

    return { ok: true as const, moved, skipped, missing, folders };
  }
}
