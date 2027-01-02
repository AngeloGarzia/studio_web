import { Prisma, type PrismaClient } from "@prisma/client";
import { computeStayPricing } from "../modules/pricing/pricing.service.js";
import { nightCount, parisTodayYmd, utcYmd } from "./parisDate.js";

const DAY = 86_400_000;
type Night = { date: Date; priceCents: number; promoPercent: number | null; promoLabel: string | null; arrivalAllowed: boolean; departureAllowed: boolean };
type Range = { startDate: Date; endDate: Date };
export type FromPrice = { amountCents: number; period: "NIGHT" | "WEEK" | "MONTH" };
export type StayCheck = { bookable: boolean; reason: string | null; nights: number; totalCents: number | null };

const net = (n: Night) => Math.max(0, n.priceCents - (n.promoPercent ? Math.round((n.priceCents * n.promoPercent) / 100) : 0));

/** T1 : prix de la semaine réelle la moins chère (7 nuits consécutives, libres, réservables), sinon de la nuit la moins chère. */
export function honestFromPrice(nights: Night[], busy: Range[], minNights: number): FromPrice | null {
  const taken = (t: number) => busy.some((r) => r.startDate.getTime() < t + DAY && r.endDate.getTime() > t);
  const byTime = new Map(nights.map((n) => [n.date.getTime(), n]));
  const free = nights.filter((n) => net(n) > 0 && !taken(n.date.getTime()));
  if (!free.length) return null;
  let week = Infinity;
  if (minNights <= 7) {
    for (const first of free) {
      const start = first.date.getTime();
      if (!first.arrivalAllowed || byTime.get(start + 7 * DAY)?.departureAllowed === false) continue;
      let sum = 0;
      for (let i = 0; i < 7; i++) {
        const n = byTime.get(start + i * DAY);
        if (!n || net(n) <= 0 || taken(start + i * DAY)) {
          sum = Infinity;
          break;
        }
        sum += net(n);
      }
      week = Math.min(week, sum);
    }
  }
  if (Number.isFinite(week)) return { amountCents: week, period: "WEEK" };
  return { amountCents: free.reduce((m, n) => Math.min(m, net(n)), Infinity), period: "NIGHT" };
}

function group<T extends { establishmentId: string }>(rows: T[]) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(row.establishmentId);
    if (list) list.push(row);
    else map.set(row.establishmentId, [row]);
  }
  return map;
}

const nightSelect = { establishmentId: true, date: true, priceCents: true, promoPercent: true, promoLabel: true, arrivalAllowed: true, departureAllowed: true };

/** Même calcul que honestFromPrice, fait en base : une seule ligne remonte par logement. */
export async function fromPrices(db: PrismaClient, from: Date, onlyId?: string) {
  const scope = onlyId
    ? Prisma.sql`e."id" = ${onlyId}`
    : Prisma.sql`e."isVisible" AND e."archivedAt" IS NULL AND e."publicationStatus"::text IN ('PUBLISHED', 'PENDING_WITHDRAWAL') AND e."rentalKind"::text = 'FURNISHED_TOURISM'`;
  const start = from.toISOString();
  const rows = await db.$queryRaw<Array<{ id: string; week: number | null; night: number }>>`
    WITH scope AS (
      SELECT e."id", coalesce(s."minNights", 1) AS min_nights
      FROM "Establishment" e LEFT JOIN "SiteSettings" s ON s."establishmentId" = e."id"
      WHERE ${scope}
    ),
    busy AS (
      SELECT b."establishmentId" AS id, b."startDate" AS s, b."endDate" AS e FROM "Booking" b JOIN scope ON scope."id" = b."establishmentId"
      WHERE b."status"::text = 'CONFIRMED' AND b."endDate" > ${start}::timestamp
      UNION ALL
      SELECT c."establishmentId", c."startDate", c."endDate" FROM "CalendarBlock" c JOIN scope ON scope."id" = c."establishmentId"
      WHERE c."endDate" > ${start}::timestamp
    ),
    taken AS (
      SELECT DISTINCT d."id" FROM busy JOIN "DayConfig" d ON d."establishmentId" = busy.id
        AND d."date" > busy.s - interval '1 day' AND d."date" < busy.e
    ),
    nights AS (
      SELECT d."establishmentId" AS id, scope.min_nights, d."date", d."arrivalAllowed" AS arr, d."departureAllowed" AS dep,
        CASE WHEN taken."id" IS NULL
          THEN greatest(0, d."priceCents" - floor((d."priceCents"::numeric * coalesce(d."promoPercent", 0) + 50) / 100)::int)
          ELSE 0 END AS net
      FROM "DayConfig" d JOIN scope ON scope."id" = d."establishmentId" LEFT JOIN taken ON taken."id" = d."id"
      WHERE d."date" >= ${start}::timestamp
    ),
    spans AS (
      SELECT *,
        sum(net) OVER w AS total, min(net) OVER w AS low, count(*) OVER w AS n, max("date") OVER w AS last,
        lead("date", 7) OVER o AS out_date, lead(dep, 7) OVER o AS out_ok
      FROM nights
      WINDOW o AS (PARTITION BY id ORDER BY "date"), w AS (PARTITION BY id ORDER BY "date" ROWS BETWEEN CURRENT ROW AND 6 FOLLOWING)
    )
    SELECT id,
      (min(total) FILTER (WHERE min_nights <= 7 AND arr AND n = 7 AND low > 0 AND last = "date" + interval '6 days'
        AND NOT (out_date IS NOT DISTINCT FROM "date" + interval '7 days' AND out_ok IS FALSE)))::int AS week,
      min(net)::int AS night
    FROM spans WHERE net > 0 GROUP BY id`;
  const out = new Map<string, FromPrice | null>();
  for (const r of rows) out.set(r.id, r.week != null ? { amountCents: r.week, period: "WEEK" } : { amountCents: r.night, period: "NIGHT" });
  return out;
}

/** Mêmes règles que la demande de réservation, plus l’existence d’un tarif sur chaque nuit. */
export async function checkStays(db: PrismaClient, ids: string[], start: Date, end: Date) {
  const where = { establishmentId: { in: ids } };
  const [nights, rules, settings] = await Promise.all([
    db.dayConfig.findMany({ where: { ...where, date: { gte: start, lte: end } }, select: nightSelect }),
    db.stayPromoRule.findMany({ where: { ...where, active: true } }),
    db.siteSettings.findMany({ where, select: { establishmentId: true, minNights: true, maintenanceMode: true } })
  ]);
  const nightsBy = group(nights);
  const rulesBy = group(rules);
  const settingsBy = new Map(settings.map((s) => [s.establishmentId, s]));
  const count = nightCount(start, end);
  const out = new Map<string, StayCheck>();
  for (const id of ids) {
    const rows = nightsBy.get(id) ?? [];
    const s = settingsBy.get(id);
    const at = (d: Date) => rows.find((r) => r.date.getTime() === d.getTime());
    const pricing = computeStayPricing(start, end, rows, rulesBy.get(id) ?? []);
    const reason = s?.maintenanceMode
      ? "MAINTENANCE_MODE"
      : utcYmd(start) < parisTodayYmd()
        ? "PAST_DATES"
        : count < (s?.minNights ?? 1)
          ? "MIN_NIGHTS"
          : at(start)?.arrivalAllowed === false
            ? "ARRIVAL_NOT_ALLOWED"
            : at(end)?.departureAllowed === false
              ? "DEPARTURE_NOT_ALLOWED"
              : pricing.totalCents == null
                ? "NO_PRICE"
                : null;
    out.set(id, { bookable: !reason, reason, nights: count, totalCents: pricing.totalCents });
  }
  return out;
}
