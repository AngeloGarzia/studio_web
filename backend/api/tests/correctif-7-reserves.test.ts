import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createAdmin, createClient, createManagerWithLodgings, createOwnerA, createOwnerB } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

const store = vi.hoisted(() => new Map<string, { body: Buffer; type: string }>());
vi.mock("../src/infra/s3.js", async () => {
  const { Readable } = await import("node:stream");
  return {
    createS3ObjectStorage: () => ({
      presignPutObject: async (key: string) => ({ uploadUrl: `mem://${key}` }),
      deleteObject: async (key: string) => void store.delete(key),
      getObjectStream: async (key: string) => {
        const o = store.get(key);
        if (!o) throw new Error("NoSuchKey");
        return { ContentType: o.type, ContentLength: o.body.length, Body: Readable.from([o.body]) };
      },
      putObjectBuffer: async (key: string, body: Buffer, type: string) => void store.set(key, { body, type }),
      copyObject: async () => false
    })
  };
});

const photo = (format: "jpeg" | "png" | "webp") =>
  sharp({ create: { width: 40, height: 20, channels: 3, background: "#888" } })
    .withExif({ IFD0: { Artist: "AuteurSecret" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "43/1 26/1 0/1" } })
    .withMetadata({ orientation: 6 })
    .toFormat(format)
    .toBuffer();
async function served(id: string) {
  const res = await httpClient().get(`/api/public/media/${id}`).buffer(true).parse((r, cb) => {
    const parts: Buffer[] = [];
    r.on("data", (c: Buffer) => parts.push(c));
    r.on("end", () => cb(null, Buffer.concat(parts)));
  });
  expect(res.status).toBe(200);
  return res.body as Buffer;
}
async function expectClean(buf: Buffer) {
  const meta = await sharp(buf).metadata();
  expect(meta.exif).toBeUndefined();
  expect(buf.includes("AuteurSecret")).toBe(false);
  expect([meta.width, meta.height]).toEqual([20, 40]);
}

describe("correctif 7", () => {
  it("EXIF et GPS retirés de l’original publié, orientation conservée", async () => {
    const w = await createOwnerA();
    const agent = await loginCookieClient(w.owner);
    for (const format of ["jpeg", "png", "webp"] as const) {
      const body = await photo(format);
      expect((await sharp(body).metadata()).exif).toBeDefined();
      const contentType = `image/${format}`;
      const res = await agent.post("/api/admin/portfolio/upload").send({ type: "image", filename: "f", contentType, byteSize: body.length });
      store.set(String(res.body.uploadUrl).slice(6), { body, type: contentType });
      expect((await agent.post(`/api/admin/portfolio/${res.body.media.id}/confirm`)).status).toBe(200);
      await expectClean(await served(res.body.media.id));
    }
  });

  it("une photo antérieure est nettoyée à la première lecture, sans perte", async () => {
    const w = await createOwnerA();
    store.set("old.jpg", { body: await photo("jpeg"), type: "application/octet-stream" });
    const m = await prisma.portfolioMedia.create({ data: { establishmentId: w.lodging.id, type: "image", s3Key: "old.jpg", isPublished: true } });
    await expectClean(await served(m.id));
    await expectClean(store.get("old.jpg")!.body);
    await expectClean(await served(m.id));
  });

  it("un OWNER simple membre ne se rattache pas lui-même ; un propriétaire garde la main sur ses fiches locales", async () => {
    const a = await createOwnerA();
    const b = await createOwnerB();
    await prisma.establishmentMember.create({ data: { userId: a.owner.id, establishmentId: b.lodging.id } });
    const agent = await loginCookieClient(a.owner);
    const local = await agent.post("/api/admin/owners").send({ firstName: "L", lastName: "L" });
    for (const ownerId of [a.ownerProfileId, local.body.id]) {
      expect((await agent.post(`/api/admin/establishments/${b.lodging.id}/owners`).send({ ownerId })).status).toBe(403);
    }
    expect(await prisma.establishmentOwner.count({ where: { establishmentId: b.lodging.id } })).toBe(1);
    const second = await prisma.establishment.create({ data: { name: "A2", slug: "a2" } });
    await prisma.establishmentOwner.create({ data: { establishmentId: second.id, ownerId: a.ownerProfileId } });
    await prisma.establishmentMember.create({ data: { userId: a.owner.id, establishmentId: second.id } });
    expect((await agent.post(`/api/admin/establishments/${second.id}/owners`).send({ ownerId: local.body.id })).status).toBeLessThan(300);
  });

  it("recherche annuaire et réservations au-delà de la première page, sans fuite au gestionnaire", async () => {
    const w = await createOwnerA();
    const id = w.lodging.id;
    await prisma.owner.createMany({ data: Array.from({ length: 105 }, (_, i) => ({ firstName: "A", lastName: `A${i}` })) });
    const far = await prisma.owner.create({ data: { firstName: "Zoé", lastName: "Zzz", email: "cachee@test.local", establishments: { create: { establishmentId: id } } } });
    const admin = await loginCookieClient(await createAdmin());
    expect((await admin.get("/api/admin/directory?q=zo%C3%A9%20zzz")).body.owners.map((o: { id: string }) => o.id)).toEqual([far.id]);
    const manager = await loginCookieClient(await createManagerWithLodgings({ email: "m@test.local", lodgingIds: [id] }));
    expect((await manager.get("/api/admin/directory?q=cachee")).body.owners).toHaveLength(0);
    expect((await manager.get("/api/admin/directory?q=zzz")).body.owners).toHaveLength(1);

    const c = await createClient("masse@test.local");
    const needle = await createClient("aiguille@test.local");
    await prisma.user.update({ where: { id: needle.id }, data: { profileName: "Jeanne Aiguille" } });
    const stay = { establishmentId: id, startDate: new Date("2025-03-10"), endDate: new Date("2025-03-12"), status: "CONFIRMED" as const };
    const old = await prisma.booking.create({ data: { ...stay, userId: needle.id, createdAt: new Date("2024-01-01") } });
    await prisma.booking.createMany({ data: Array.from({ length: 105 }, () => ({ ...stay, userId: c.id, startDate: new Date("2024-01-10"), endDate: new Date("2024-01-12"), status: "CANCELLED" as const })) });
    const agent = await loginCookieClient(w.owner);
    const ids = async (q: string, who = agent) => (await who.get(`/api/admin/bookings?${q}`)).body.map((b: { id: string }) => b.id);
    expect(await ids("q=aiguille")).toEqual([old.id]);
    expect(await ids("q=10/03/2025")).toEqual([old.id]);
    expect(await ids("status=CONFIRMED")).toEqual([old.id]);
    await prisma.monthlyTenant.create({ data: { establishmentId: id, name: "Jeanne Aiguille", email: "aiguille@test.local" } });
    expect(await ids("q=aiguille", manager)).toEqual([]);
  });

  it("quittances : séjours commencés, du plus récent au plus ancien, page par page", async () => {
    const w = await createOwnerA();
    const c = await createClient();
    const mk = (d: string, status: "CONFIRMED" | "CANCELLED" = "CONFIRMED") =>
      prisma.booking.create({ data: { establishmentId: w.lodging.id, userId: c.id, startDate: new Date(d), endDate: new Date(+new Date(d) + 86_400_000), status } });
    const recent = await mk("2025-06-01");
    const older = await mk("2025-01-01");
    await mk("2099-01-01");
    await mk("2025-07-01", "CANCELLED");
    const agent = await loginCookieClient(w.owner);
    const page = async (o: number) => (await agent.get(`/api/admin/bookings?started=1&limit=1&offset=${o}`)).body.map((b: { id: string }) => b.id);
    expect(await page(0)).toEqual([recent.id]);
    expect(await page(1)).toEqual([older.id]);
  });
});
