import type { PrismaClient } from "@prisma/client";
import { computeStayPricing } from "../modules/pricing/pricing.service.js";
import { nightCount, parisTodayYmd, utcYmd } from "./parisDate.js";
import { PUBLIC_SEASONAL_WHERE } from "./publicCatalog.js";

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

export async function fromPrices(db: PrismaClient, from: Date, onlyId?: string) {
  const establishment = onlyId ? { id: onlyId } : PUBLIC_SEASONAL_WHERE;
  const range = { establishmentId: true, startDate: true, endDate: true };
  const [nights, bookings, blocks, settings] = await Promise.all([
    db.dayConfig.findMany({ where: { establishment, date: { gte: from } }, select: nightSelect }),
    db.booking.findMany({ where: { establishment, status: "CONFIRMED", endDate: { gt: from } }, select: range }),
    db.calendarBlock.findMany({ where: { establishment, endDate: { gt: from } }, select: range }),
    db.siteSettings.findMany({ where: { establishment }, select: { establishmentId: true, minNights: true } })
  ]);
  const busy = group([...bookings, ...blocks]);
  const mins = new Map(settings.map((s) => [s.establishmentId, s.minNights]));
  const out = new Map<string, FromPrice | null>();
  for (const [id, rows] of group(nights)) out.set(id, honestFromPrice(rows, busy.get(id) ?? [], mins.get(id) ?? 1));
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
