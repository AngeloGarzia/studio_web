import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { sniffMediaType } from "../src/shared/imageCheck.js";
import { createOwnerA } from "./factories.js";
import { httpClient } from "./http.js";

const mem = vi.hoisted(() => ({
  store: new Map<string, { body: Buffer; type: string; contentLength?: number }>(),
  reads: 0,
  puts: 0
}));
vi.mock("../src/infra/s3.js", async () => {
  const { Readable } = await import("node:stream");
  return {
    createS3ObjectStorage: () => ({
      presignPutObject: async (key: string) => ({ uploadUrl: `mem://${key}` }),
      deleteObject: async (key: string) => void mem.store.delete(key),
      getObjectStream: async (key: string) => {
        mem.reads++;
        const o = mem.store.get(key);
        if (!o) throw new Error("NoSuchKey");
        return { ContentType: o.type, ContentLength: o.contentLength ?? o.body.length, Body: Readable.from([o.body]) };
      },
      putObjectBuffer: async (key: string, body: Buffer, type: string) => {
        mem.puts++;
        mem.store.set(key, { body, type });
      },
      copyObject: async (a: string, b: string) => {
        const o = mem.store.get(a);
        if (!o) return false;
        mem.store.set(b, o);
        return true;
      }
    })
  };
});

const photo = () =>
  sharp({ create: { width: 40, height: 20, channels: 3, background: "#888" } })
    .withExif({ IFD0: { Artist: "AuteurSecret" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "43/1 26/1 0/1" } })
    .jpeg()
    .toBuffer();

function ftyp(major: string, compatible: string[] = [], opts: { size?: number; largesize?: boolean } = {}) {
  const brands = [major, "0000", ...compatible];
  const header = opts.largesize ? 16 : 8;
  const size = opts.size ?? header + brands.length * 4;
  const buf = Buffer.alloc(Math.max(size, header + brands.length * 4));
  buf.writeUInt32BE(opts.largesize ? 1 : size, 0);
  buf.write("ftyp", 4, "latin1");
  if (opts.largesize) buf.writeBigUInt64BE(BigInt(size), 8);
  brands.forEach((b, i) => buf.write(b.padEnd(4, " ").slice(0, 4), header + i * 4, "latin1"));
  return buf;
}

async function get(id: string, variant?: string) {
  const res = await httpClient()
    .get(`/api/public/media/${id}${variant ? `?variant=${variant}` : ""}`)
    .buffer(true)
    .parse((r, cb) => {
      const parts: Buffer[] = [];
      r.on("data", (c: Buffer) => parts.push(c));
      r.on("end", () => cb(null, Buffer.concat(parts)));
    });
  return { status: res.status, body: res.body as Buffer, type: res.headers["content-type"] as string };
}

async function media(body: Buffer, data: Record<string, unknown> = {}, key = "old/photo.jpg", storedType = "image/jpeg") {
  const w = await createOwnerA();
  mem.store.set(key, { body, type: storedType });
  const row = await prisma.portfolioMedia.create({
    data: { establishmentId: w.lodging.id, type: "image", s3Key: key, isPublished: true, ...data } as never
  });
  return row.id;
}

beforeEach(() => {
  Object.assign(mem, { reads: 0, puts: 0 });
  mem.store.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("correctif3-1 : aucun objet public servi brut", () => {
  it("image GPS legacy déclarée vidéo : 404, jamais servie, sans relire", async () => {
    const id = await media(await photo(), { type: "video" }, "old/v.mp4", "video/mp4");
    for (let i = 0; i < 5; i++) {
      const res = await get(id);
      expect(res.status).toBe(404);
      expect(res.body.includes("AuteurSecret")).toBe(false);
    }
    expect(mem.reads).toBe(1);
  });

  it("vignette legacy copie de l'original GPS : réencodée", async () => {
    const clean = await sharp({ create: { width: 10, height: 10, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    const id = await media(clean, { metadataStripped: true, thumbS3Key: "old/thumb.jpg" });
    mem.store.set("old/thumb.jpg", { body: await photo(), type: "image/jpeg" });
    const res = await get(id, "thumb");
    expect(res.status).toBe(200);
    expect((await sharp(res.body).metadata()).exif).toBeUndefined();
    expect(mem.store.get("old/thumb.jpg")!.body.includes("AuteurSecret")).toBe(false);
  });

  it("metadataStripped mensonger : revérifié, puis objet remplacé même clé", async () => {
    const id = await media(await photo(), { metadataStripped: true });
    let res = await get(id);
    expect(res.status).toBe(200);
    expect(res.body.includes("AuteurSecret")).toBe(false);
    mem.store.set("old/photo.jpg", { body: await photo(), type: "image/jpeg" });
    res = await get(id);
    expect(res.body.includes("AuteurSecret")).toBe(false);
    expect((await sharp(res.body).metadata()).exif).toBeUndefined();
  });

  it.each(["miaf", "mif2", "avio", "avci", "vvic", "jpeg", "1pic", "MiHB", "MA1B", "heic"])(
    "marque image %s en majeure ou compatible : pas une vidéo",
    (brand) => {
      expect(sniffMediaType(ftyp(brand, ["isom"]))).toBeNull();
      expect(sniffMediaType(ftyp("isom", [brand]))).toBeNull();
    }
  );

  it("ftyp taille 0, largesize, >256 et malformées", () => {
    const zero = ftyp("isom", ["heic"], { size: 0 });
    expect(sniffMediaType(zero)).toBeNull();
    expect(sniffMediaType(ftyp("isom", ["heic"], { largesize: true }))).toBeNull();
    expect(sniffMediaType(ftyp("isom", ["mp42"], { largesize: true }))).toBe("video/mp4");
    const many = Array.from({ length: 80 }, () => "mp42");
    expect(sniffMediaType(ftyp("isom", [...many, "heic"]))).toBeNull();
    expect(sniffMediaType(ftyp("isom", [], { size: 12 }))).toBeNull();
    expect(sniffMediaType(ftyp("isom", ["mp42"], { size: 9999 }))).toBeNull();
    expect(sniffMediaType(ftyp("qt  ", ["qt  "]))).toBe("video/quicktime");
    expect(sniffMediaType(ftyp("isom", ["mp42", "avc1"]))).toBe("video/mp4");
    expect(sniffMediaType(ftyp("inconnu".slice(0, 4), ["isom"]))).toBeNull();
  });

  it("vidéo valide servie avec le type réel, pas le type stocké", async () => {
    const body = ftyp("isom", ["mp42"]);
    const id = await media(body, { type: "video" }, "old/v.mp4", "image/jpeg");
    const res = await get(id);
    expect(res.status).toBe(200);
    expect(res.type).toContain("video/mp4");
    expect(res.body.equals(body)).toBe(true);
  });

  it("objet absent et image trop grosse : 404 mémorisé", async () => {
    const w = await createOwnerA();
    const row = await prisma.portfolioMedia.create({
      data: { establishmentId: w.lodging.id, type: "image", s3Key: "old/absent.jpg", isPublished: true }
    });
    for (let i = 0; i < 5; i++) expect((await get(row.id)).status).toBe(404);
    expect(mem.reads).toBe(1);
    mem.store.set("old/big.jpg", { body: await photo(), type: "image/jpeg", contentLength: 16_000_000 });
    const id = (await prisma.portfolioMedia.create({
      data: { establishmentId: w.lodging.id, type: "image", s3Key: "old/big.jpg", isPublished: true }
    })).id;
    for (let i = 0; i < 3; i++) expect((await get(id)).status).toBe(404);
  });

  it("lectures concurrentes d'une image GPS : un seul nettoyage", async () => {
    const id = await media(await photo());
    const all = await Promise.all(Array.from({ length: 5 }, () => get(id)));
    for (const res of all) {
      expect(res.status).toBe(200);
      expect(res.body.includes("AuteurSecret")).toBe(false);
    }
    expect(mem.puts).toBe(1);
  });
});
