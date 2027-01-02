import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import { PrismaEstablishmentRepository } from "../src/modules/establishment/establishment.repository.js";
import { createAdmin, createClient, createManagerWithLodgings, createOwnerA, seedVisibleEstablishment } from "./factories.js";
import { httpClient, loginCookieClient } from "./http.js";

const at = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 1000);
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

async function seedBookings(establishmentId: string, userId: string, n: number) {
  await prisma.booking.createMany({
    data: range(n).map((i) => ({ id: `b${String(i).padStart(3, "0")}`, establishmentId, userId, createdAt: at(i), startDate: at(0), endDate: at(90000), status: "CANCELLED" as const }))
  });
}
async function seedReviews(establishmentId: string, authorId: string, n: number, status: "PENDING" | "PUBLISHED") {
  await seedBookings(establishmentId, authorId, n);
  await prisma.review.createMany({
    data: range(n).map((i) => ({ establishmentId, authorId, bookingId: `b${String(i).padStart(3, "0")}`, rating: 5, body: `avis ${i}`, status, createdAt: at(i) }))
  });
}
const src = (p: string) => readFileSync(resolve(process.cwd(), p), "utf8");

describe("lot5b pagination", () => {
  it("chat : derniers messages d’abord, historique par curseur, curseur étranger refusé", async () => {
    const w = await createOwnerA();
    const u = await createClient();
    const other = await createClient("o@test.local");
    const c = await prisma.conversation.create({ data: { clientId: u.id, establishmentId: w.lodging.id } });
    const c2 = await prisma.conversation.create({ data: { clientId: other.id, establishmentId: w.lodging.id } });
    const foreign = await prisma.message.create({ data: { conversationId: c2.id, senderId: other.id, body: "secret" } });
    await prisma.message.createMany({ data: range(120).map((i) => ({ conversationId: c.id, senderId: u.id, body: `${u.email} ${i}`, createdAt: at(i) })) });
    const agent = await loginCookieClient(u);
    const first = (await agent.get(`/api/chat/messages/${c.id}`)).body;
    expect(first).toHaveLength(50);
    expect(first[49].body).toMatch(/ 119$/);
    const prev = (await agent.get(`/api/chat/messages/${c.id}?before=${first[0].id}`)).body;
    expect(prev).toHaveLength(50);
    expect(prev[49].body).toMatch(/ 69$/);
    const rest = (await agent.get(`/api/chat/messages/${c.id}?before=${prev[0].id}`)).body;
    expect(rest).toHaveLength(20);
    expect((await agent.get(`/api/chat/messages/${c.id}?before=${foreign.id}`)).status).toBe(400);
    const m = await loginCookieClient(await createManagerWithLodgings({ email: "m@test.local", lodgingIds: [w.lodging.id] }));
    const masked = await m.get(`/api/chat/messages/${c.id}?before=${first[0].id}`);
    expect(masked.body).toHaveLength(50);
    expect(JSON.stringify(masked.body)).not.toContain(u.email);
  });

  it("réservations : pages bornées, sans doublon, paramètres invalides refusés", async () => {
    const w = await createOwnerA();
    const u = await createClient();
    await seedBookings(w.lodging.id, u.id, 105);
    for (const [who, url] of [[u, "/api/bookings/me"], [w.owner, "/api/admin/bookings"]] as const) {
      const agent = await loginCookieClient(who);
      const a = (await agent.get(url)).body;
      expect(a).toHaveLength(100);
      const b = (await agent.get(`${url}?offset=100`)).body;
      expect(b).toHaveLength(5);
      expect(new Set([...a, ...b].map((x: { id: string }) => x.id)).size).toBe(105);
      expect((await agent.get(`${url}?limit=3`)).body).toHaveLength(3);
      for (const q of ["limit=100000", "limit=0", "offset=-1", "offset=abc", "limit=1&limit=2"]) expect((await agent.get(`${url}?${q}`)).status).toBe(400);
    }
  });

  it("avis : listes admin et fiche publique bornées", async () => {
    const e = await seedVisibleEstablishment();
    const u = await createClient();
    await seedReviews(e.id, u.id, 105, "PUBLISHED");
    const admin = await loginCookieClient(await createAdmin());
    expect((await admin.get("/api/admin/reviews/published")).body).toHaveLength(100);
    expect((await admin.get("/api/admin/reviews/published?offset=100")).body).toHaveLength(5);
    const pub = httpClient();
    const page = (await pub.get(`/api/public/establishments/by-slug/${e.slug}`)).body;
    expect(page.reviews).toHaveLength(20);
    expect(page.reviewsTotal).toBe(105);
    const more = (await pub.get(`/api/public/establishments/by-slug/${e.slug}/reviews?offset=20`)).body;
    expect(more[0].body).toBe("avis 84");
    await prisma.establishment.update({ where: { id: e.id }, data: { isVisible: false } });
    expect((await pub.get(`/api/public/establishments/by-slug/${e.slug}/reviews`)).status).toBe(404);
    await prisma.review.updateMany({ data: { status: "PENDING" } });
    expect((await admin.get("/api/admin/reviews")).body).toHaveLength(100);
  });

  it("annuaire : chaque liste est paginée après masquage", async () => {
    const w = await createOwnerA();
    await prisma.user.createMany({ data: range(105).map((i) => ({ email: `u${String(i).padStart(3, "0")}@test.local`, passwordHash: "x", role: "CLIENT" as const })) });
    const admin = await loginCookieClient(await createAdmin());
    const a = (await admin.get("/api/admin/directory")).body;
    expect(a.users).toHaveLength(100);
    const b = (await admin.get("/api/admin/directory?offset=100")).body;
    expect(b.users).toHaveLength(7);
    expect(b.owners).toHaveLength(0);
    const m = await loginCookieClient(await createManagerWithLodgings({ email: "m@test.local", lodgingIds: [w.lodging.id] }));
    const masked = await m.get("/api/admin/directory?limit=1&offset=0");
    expect(masked.status).toBe(200);
    expect(JSON.stringify(masked.body)).not.toContain(w.owner.email);
  });
});

describe("lot5b requêtes et structure", () => {
  it("index : EXPLAIN utilise les index ciblés", async () => {
    const plan = (sql: string) =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
        return JSON.stringify(await tx.$queryRawUnsafe(`EXPLAIN ${sql}`));
      });
    expect(await plan(`SELECT id FROM "Booking" WHERE "userId" = 'x' ORDER BY "createdAt" DESC LIMIT 10`)).toContain("Booking_userId_createdAt_idx");
    expect(await plan(`SELECT id FROM "Booking" WHERE status = 'PENDING' AND "respondBy" < now()`)).toContain("Booking_status_respondBy_idx");
    expect(await plan(`SELECT id FROM "Message" WHERE "conversationId" = 'x' ORDER BY "createdAt" DESC LIMIT 10`)).toContain("Message_conversationId_createdAt_idx");
  });

  it("catalogue : filtres appliqués en base avec le même résultat", async () => {
    const a = await seedVisibleEstablishment("A");
    const b = await prisma.establishment.create({ data: { name: "B", slug: "b", isVisible: true, publicationStatus: "PUBLISHED", maxGuests: 6, pmrAccessible: true, settings: { create: { studioName: "B", city: " sete ", equipments: [] } } } });
    const c = await prisma.establishment.create({ data: { name: "C", slug: "c", isVisible: true, publicationStatus: "PUBLISHED", maxGuests: 6, pmrAccessible: true, settings: { create: { studioName: "C", city: "Paris", equipments: [] } } } });
    await prisma.establishment.update({ where: { id: a.id }, data: { maxGuests: null } });
    await prisma.calendarBlock.create({ data: { establishmentId: b.id, startDate: new Date("2030-06-01"), endDate: new Date("2030-06-05") } });
    const ids = async (q: string) => (await httpClient().get(`/api/public/establishments${q}`)).body.map((x: { id: string }) => x.id);
    expect(await ids("")).toEqual([a.id, b.id]);
    expect(await ids("?travelers=4")).toEqual([b.id]);
    expect(await ids("?pmr=1")).toEqual([b.id]);
    expect(await ids("?place=S%C3%A8te")).toEqual([b.id]);
    expect(await ids("?place=Paris")).toEqual([]);
    expect(await ids("?arrival=2030-06-02&departure=2030-06-04")).toEqual([a.id]);
    const repo = new PrismaEstablishmentRepository(prisma);
    const rows = await repo.listPublicCards("seasonal", { maxGuests: { gte: 4 } });
    expect(rows.map((r) => r.id).sort()).toEqual([b.id, c.id].sort());
  });

  it("structure : chargement différé, select unique, listes partagées, dépendances de dev", () => {
    const home = src("../../frontend/web/src/pages/HomePage.tsx");
    expect(home).not.toMatch(/from "@fullcalendar\/(react|daygrid|multimonth)"/);
    expect(home).not.toContain('from "../components/EstablishmentsMap"');
    expect(src("../../frontend/web/src/App.tsx")).toContain('import("./pages/ChatPage")');
    expect(src("src/modules/establishment/establishment.repository.ts").match(/tourismRegistrationNumber: true/g)).toHaveLength(1);
    expect(src("../../frontend/web/src/lib/communes.ts")).toContain("backend/api/src/shared/lists");
    expect(src("../../frontend/web/src/lib/bookingPlatforms.ts")).toContain("backend/api/src/shared/lists");
    const pkg = JSON.parse(src("package.json"));
    expect(Object.keys(pkg.dependencies).filter((d) => d.startsWith("@types/") || d === "typescript")).toEqual([]);
    expect(pkg.dependencies.prisma).toBeTruthy();
  });
});
