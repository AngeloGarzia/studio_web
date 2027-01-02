import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { prisma } from "../src/infra/db.js";
import { createClient, createOwnerA, seedVisibleEstablishment } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

const store = vi.hoisted(() => new Map<string, { body: Buffer; type: string }>());
vi.mock("../src/infra/s3.js", () => ({
  createS3ObjectStorage: () => ({
    presignPutObject: async (key: string) => ({ uploadUrl: `mem://${key}` }),
    deleteObject: async (key: string) => void store.delete(key),
    getObjectStream: async (key: string) => {
      const o = store.get(key);
      if (!o) throw new Error("NoSuchKey");
      return { ContentType: o.type, ContentLength: o.body.length, Body: Readable.from([o.body]) };
    },
    putObjectBuffer: async (key: string, body: Buffer, type: string) => void store.set(key, { body, type }),
    copyObject: async (a: string, b: string) => (store.has(a) ? (store.set(b, store.get(a)!), true) : false)
  })
}));

const png = (w = 20, h = 20) => sharp({ create: { width: w, height: h, channels: 3, background: "#fff" } }).png().toBuffer();
const html = Buffer.from("<html><script>alert(1)</script></html>".padEnd(100, " "));

async function uploader() {
  store.clear();
  const w = await createOwnerA();
  const agent = await loginCookieClient(w.owner);
  const upload = async (body: Buffer, type = "image", contentType = "image/png") => {
    const res = await agent.post("/api/admin/portfolio/upload").send({ type, filename: "f.bin", contentType, byteSize: body.length });
    expect(res.status).toBe(200);
    const key = String(res.body.uploadUrl).slice(6);
    store.set(key, { body, type: contentType });
    return { id: res.body.media.id as string, key, media: res.body.media };
  };
  return { w, agent, upload };
}

describe("lot3.4 uploads", () => {
  it("média invisible avant confirmation, par toutes les routes, puis servi avec en-têtes sûrs", async () => {
    const { agent, upload } = await uploader();
    const m = await upload(await png());
    expect(m.media.isPublished).toBe(false);
    expect((await httpClient().get(`/api/public/media/${m.id}`)).status).toBe(404);
    expect((await agent.patch(`/api/admin/portfolio/${m.id}`).send({ isPublished: true })).status).toBe(409);
    expect((await agent.post(`/api/admin/portfolio/${m.id}/confirm`)).status).toBe(200);
    store.set(m.key, { body: html, type: "text/html" });
    const res = await httpClient().get(`/api/public/media/${m.id}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toContain("sandbox");
  });

  it("contenu falsifié, type incohérent, taille réelle et pixels excessifs refusés et purgés", async () => {
    const { agent, upload } = await uploader();
    const cases: Array<[Buffer, string, string]> = [
      [html, "image", "image/png"],
      [html, "video", "video/mp4"],
      [await png(), "video", "video/mp4"],
      [Buffer.concat([await png(), Buffer.alloc(16 * 1024 * 1024)]), "image", "image/png"],
      [await png(9000, 9000), "image", "image/png"]
    ];
    for (const [body, type, ct] of cases) {
      const res = await agent.post("/api/admin/portfolio/upload").send({ type, filename: "f", contentType: ct, byteSize: 100 });
      store.set(String(res.body.uploadUrl).slice(6), { body, type: ct });
      expect((await agent.post(`/api/admin/portfolio/${res.body.media.id}/confirm`)).status).toBe(400);
    }
    expect(await prisma.portfolioMedia.count()).toBe(0);
    expect(store.size).toBe(0);
    const m = await upload(html);
    expect((await agent.post(`/api/admin/portfolio/${m.id}/thumbnail`)).status).toBe(400);
    await agent.post("/api/admin/portfolio/thumbnails/backfill");
    expect(await prisma.portfolioMedia.count({ where: { isPublished: true } })).toBe(0);
    expect((await agent.post("/api/admin/portfolio/upload").send({ type: "image", filename: "f", contentType: "video/mp4", byteSize: 10 })).status).toBe(400);
  });

  it("un ancien objet de type inattendu n’est jamais servi en ligne", async () => {
    store.clear();
    const e = await seedVisibleEstablishment();
    const m = await prisma.portfolioMedia.create({ data: { establishmentId: e.id, type: "image", s3Key: "old", isPublished: true } });
    store.set("old", { body: html, type: "text/html" });
    expect((await httpClient().get(`/api/public/media/${m.id}`)).status).toBe(404);
    await prisma.portfolioMedia.update({ where: { id: m.id }, data: { type: "video" } });
    const res = await httpClient().get(`/api/public/media/${m.id}`);
    expect(res.headers["content-type"]).toBe("application/octet-stream");
    expect(res.headers["content-disposition"]).toBe("attachment");
  });

  it("capture plateforme et signature : contenu réel vérifié", async () => {
    const { w, agent } = await uploader();
    const c = await createClient();
    const b = await prisma.booking.create({ data: { establishmentId: w.lodging.id, userId: c.id, startDate: new Date("2030-01-01"), endDate: new Date("2030-01-02"), platform: "Airbnb" } });
    const put = (body: Buffer) => agent.put(`/api/admin/bookings/${b.id}/platform-image`).set("Content-Type", "image/png").send(body);
    expect((await put(html)).body.error).toBe("IMAGE_TYPE");
    expect((await put(await png())).status).toBe(200);
    expect((await agent.get(`/api/admin/bookings/${b.id}/platform-image`)).headers["x-content-type-options"]).toBe("nosniff");
    const huge = Buffer.from(await png());
    huge.writeUInt32BE(100000, 16);
    const sig = await agent.put(`/api/admin/directory/owners/${w.ownerProfileId}/signature`).send({ png: `data:image/png;base64,${huge.toString("base64")}` });
    expect(sig.body.error).toBe("INVALID_SIGNATURE");
  });
});

describe("lot3.5 en-têtes, limites, journaux", () => {
  it("en-têtes de sécurité présents sur succès et erreurs", async () => {
    for (const url of ["/api/health", "/api/me", "/api/inconnue"]) {
      const res = await httpClient().get(url);
      expect(res.headers["x-powered-by"]).toBeUndefined();
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["x-frame-options"]).toBe("DENY");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    }
  });

  it("les routes sensibles sont limitées, même avec une casse ou une barre finale différente", async () => {
    const e = await seedVisibleEstablishment();
    const agent = await loginCookieClient(await createClient());
    const burst = async (send: (i: number) => PromiseLike<{ status: number }>, n: number) => {
      let last = 0;
      for (let i = 0; i < n && last !== 429; i++) last = (await send(i)).status;
      return last;
    };
    expect(await burst((i) => httpClient().post(i % 2 ? `/api/public/establishments/${e.id}/REPORT/` : `/api/public/establishments/${e.id}/report`).send({}), 40)).toBe(429);
    for (const url of ["/api/reviews", "/api/reports/users/x", "/api/bookings", "/api/chat/messages/x", "/api/admin/bookings/x/send-email"]) {
      expect(await burst(() => agent.post(url).send({}), 130)).toBe(429);
    }
  });

  it("AccessLog est indexé et ignore les images", async () => {
    const idx = await prisma.$queryRawUnsafe<Array<{ indexdef: string }>>(`SELECT indexdef FROM pg_indexes WHERE tablename = 'AccessLog'`);
    expect(idx.some((i) => i.indexdef.includes("createdAt"))).toBe(true);
    await httpClient().get("/api/public/media/x");
    await httpClient().get("/api/public/calendar");
    await new Promise((r) => setTimeout(r, 200));
    const paths = (await prisma.accessLog.findMany()).map((l) => l.path);
    expect(paths).toContain("/api/public/calendar");
    expect(paths).not.toContain("/api/public/media/x");
  });
});

describe("lot3.6 dépôt", () => {
  const read = (f: string) => readFileSync(resolve(process.cwd(), "../..", f), "utf8");
  it("les ports Docker de développement n’écoutent qu’en local", () => {
    const ports = read("docker-compose.yml").match(/- "[^"]*:\d+"/g) ?? [];
    expect(ports.length).toBeGreaterThan(0);
    for (const p of ports) expect(p).toContain('"127.0.0.1:');
  });
  it("aucune clé EmailJS dans l’ancien formulaire", () => {
    expect(/publicKey\s*:\s*["'][^"']+["']/.test(read("formulaire_book.html"))).toBe(false);
  });
});
