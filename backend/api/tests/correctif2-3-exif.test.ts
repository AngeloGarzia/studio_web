import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createAdmin, createOwnerA } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

const mem = vi.hoisted(() => ({
  store: new Map<string, { body: Buffer; type: string }>(),
  reads: 0,
  beforePut: null as null | (() => Promise<void>),
  afterCopy: null as null | (() => Promise<void>)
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
        return { ContentType: o.type, ContentLength: o.body.length, Body: Readable.from([o.body]) };
      },
      putObjectBuffer: async (key: string, body: Buffer, type: string) => {
        const hook = mem.beforePut;
        mem.beforePut = null;
        await hook?.();
        mem.store.set(key, { body, type });
      },
      copyObject: async (a: string, b: string) => {
        const o = mem.store.get(a);
        if (!o) return false;
        mem.store.set(b, o);
        const hook = mem.afterCopy;
        mem.afterCopy = null;
        await hook?.();
        return true;
      }
    })
  };
});

const photo = (format: "jpeg" | "avif" | "tiff") =>
  sharp({ create: { width: 40, height: 20, channels: 3, background: "#888" } })
    .withExif({ IFD0: { Artist: "AuteurSecret" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "43/1 26/1 0/1" } })
    .toFormat(format)
    .toBuffer();
async function heic(brand = "heic") {
  const buf = Buffer.from(await photo("avif"));
  buf.write(brand, 8, "latin1");
  return buf;
}
async function get(id: string) {
  const res = await httpClient().get(`/api/public/media/${id}`).buffer(true).parse((r, cb) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => cb(null, Buffer.concat(parts)));
  });
  return { status: res.status, body: res.body as Buffer };
}
async function legacy(body: Buffer, type = "image/jpeg", key = "old/photo.jpg") {
  const w = await createOwnerA();
  mem.store.set(key, { body, type });
  return (await prisma.portfolioMedia.create({ data: { establishmentId: w.lodging.id, type: "image", s3Key: key, isPublished: true } })).id;
}
async function expectClean(id: string) {
  const res = await get(id);
  expect(res.status).toBe(200);
  expect((await sharp(res.body).metadata()).exif).toBeUndefined();
}

beforeEach(() => {
  Object.assign(mem, { reads: 0, beforePut: null, afterCopy: null });
  mem.store.clear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("3 : EXIF jamais servi brut", () => {
  it.each([
    ["HEIC", () => heic()],
    ["HEIC hevc", () => heic("hevc")],
    ["AVIF", () => photo("avif")],
    ["TIFF", () => photo("tiff")]
  ])("%s avec GPS : refusé, original intact", async (_n, make) => {
    const body = await make();
    if (_n !== "TIFF") expect(body.includes("AuteurSecret")).toBe(true);
    const id = await legacy(body, "image/heic");
    const res = await get(id);
    expect(res.body.includes("AuteurSecret")).toBe(false);
    expect(res.status).toBe(404);
    expect(mem.store.get("old/photo.jpg")!.body.equals(body)).toBe(true);
  });

  it("HEIC déguisé en vidéo refusé au dépôt", async () => {
    const w = await createOwnerA();
    const agent = await loginCookieClient(w.owner);
    const body = await heic("hevc");
    const res = await agent.post("/api/admin/portfolio/upload").send({ type: "video", filename: "f", contentType: "video/mp4", byteSize: body.length });
    mem.store.set(String(res.body.uploadUrl).slice(6), { body, type: "video/mp4" });
    expect((await agent.post(`/api/admin/portfolio/${res.body.media.id}/confirm`)).status).toBe(400);
  });

  it("réorganisation pendant le nettoyage : la nouvelle clé n’est pas marquée nettoyée", async () => {
    const id = await legacy(await photo("jpeg"));
    const admin = await loginCookieClient(await createAdmin());
    mem.beforePut = async () => { expect((await admin.post("/api/admin/portfolio/reorganize-folders")).body.moved).toBe(1); };
    await expectClean(id);
    await expectClean(id);
  });

  it("nettoyage entre la copie et le changement de clé : l’original copié n’est pas servi", async () => {
    const id = await legacy(await photo("jpeg"));
    const admin = await loginCookieClient(await createAdmin());
    mem.afterCopy = () => expectClean(id);
    expect((await admin.post("/api/admin/portfolio/reorganize-folders")).body.moved).toBe(1);
    await expectClean(id);
  });

  it("lectures répétées d’une image illisible : une seule lecture du stockage", async () => {
    const id = await legacy(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]));
    for (let i = 0; i < 5; i++) expect((await get(id)).status).toBe(404);
    expect(mem.reads).toBe(1);
  });
});
