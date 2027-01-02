import { prisma } from "../../infra/db.js";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../shared/http.js";
import { lockLodging } from "../../shared/lodgingLock.js";
import { utcYmd } from "../../shared/parisDate.js";
import { hashSetupToken, makeSetupToken } from "../../shared/password.js";
import type { MailService } from "../mail/mail.service.js";
import { mailErrorText } from "../mail/mailOutbox.js";
import { fetchIcal, IcalError, parseIcalUrl } from "./icalFetch.js";
import { buildIcal, parseIcal, type IcalEvent } from "./icalFormat.js";

export const ICAL_SYNC_EVERY_MS = 60 * 60 * 1000;
const MAX_FEEDS = 5;

type Feed = { id: string; establishmentId: string; url: string; provider: string };

export async function syncFeed(mail: MailService, feed: Feed, now = new Date()): Promise<void> {
  const { establishmentId } = feed;
  await prisma.icalFeed.updateMany({ where: { id: feed.id }, data: { lastAttemptAt: now } });
  let events: IcalEvent[];
  try {
    events = parseIcal(await fetchIcal(feed.url), now);
  } catch (e) {
    // Les blocs déjà importés restent en place.
    await prisma.icalFeed.updateMany({ where: { id: feed.id }, data: { lastError: e instanceof IcalError ? e.message : "ICAL_UNREACHABLE" } });
    return;
  }
  const fresh = await prisma.$transaction(
    async (tx) => {
      await lockLodging(tx, establishmentId);
      if (!(await tx.icalFeed.findUnique({ where: { id: feed.id }, select: { id: true } }))) return [];
      const confirmed = await tx.booking.findMany({
        where: { establishmentId, status: "CONFIRMED", endDate: { gt: now } },
        select: { id: true, startDate: true, endDate: true, platform: true }
      });
      // Airbnb renvoie nos propres dates exportées sous ce libellé : ce n’est pas une occupation externe.
      const kept = events.filter(
        (e) => !(feed.provider === "Airbnb" && e.generic && confirmed.some((b) => +b.startDate === +e.start && +b.endDate === +e.end))
      );
      const existing = new Map((await tx.calendarBlock.findMany({ where: { icalFeedId: feed.id } })).map((b) => [b.icalUid!, b]));
      const wanted = new Set(kept.map((e) => e.uid));
      const gone = [...existing.values()].filter((b) => !wanted.has(b.icalUid!)).map((b) => b.id);
      if (gone.length) await tx.calendarBlock.deleteMany({ where: { id: { in: gone } } });
      const created = kept.filter((e) => !existing.has(e.uid));
      if (created.length) {
        await tx.calendarBlock.createMany({
          data: created.map((e) => ({ establishmentId, startDate: e.start, endDate: e.end, reason: feed.provider, icalFeedId: feed.id, icalUid: e.uid }))
        });
      }
      for (const e of kept) {
        const b = existing.get(e.uid);
        if (b && (+b.startDate !== +e.start || +b.endDate !== +e.end)) {
          await tx.calendarBlock.update({ where: { id: b.id }, data: { startDate: e.start, endDate: e.end } });
        }
      }

      const overlaps = new Map<string, { bookingId: string; startDate: Date; endDate: Date }>();
      for (const b of confirmed) {
        // Même séjour saisi à la main pour cette plateforme.
        if (b.platform?.toLowerCase().startsWith(feed.provider.toLowerCase())) continue;
        const hits = kept.filter((e) => e.start < b.endDate && e.end > b.startDate);
        if (hits.length) {
          overlaps.set(b.id, {
            bookingId: b.id,
            startDate: new Date(Math.min(...hits.map((e) => +e.start))),
            endDate: new Date(Math.max(...hits.map((e) => +e.end)))
          });
        }
      }
      const known = new Set((await tx.icalConflict.findMany({ where: { feedId: feed.id }, select: { bookingId: true } })).map((c) => c.bookingId));
      await tx.icalConflict.deleteMany({ where: { feedId: feed.id, bookingId: { notIn: [...overlaps.keys()] } } });
      for (const o of overlaps.values()) {
        await tx.icalConflict.upsert({
          where: { feedId_bookingId: { feedId: feed.id, bookingId: o.bookingId } },
          create: { ...o, feedId: feed.id },
          update: { startDate: o.startDate, endDate: o.endDate }
        });
      }
      await tx.icalFeed.update({ where: { id: feed.id }, data: { lastSyncAt: now, lastError: null } });
      return [...overlaps.values()].filter((o) => !known.has(o.bookingId));
    },
    { timeout: 20_000 }
  );
  if (!fresh.length) return;
  const lodging = await prisma.establishment.findUnique({
    where: { id: establishmentId },
    select: { name: true, owners: { select: { owner: { select: { email: true, user: { select: { email: true } } } } } } }
  });
  if (!lodging) return;
  const recipients = new Set([getEnv().ADMIN_EMAIL, ...lodging.owners.map((l) => l.owner.email?.trim() || l.owner.user?.email || "")].filter(Boolean));
  const dates = fresh.map((o) => `du ${utcYmd(o.startDate)} au ${utcYmd(o.endDate)}`).join(", ");
  for (const to of recipients) {
    mail.notifyNotice({
      to,
      subject: `Conflit de calendrier : ${lodging.name}`,
      text: `Le calendrier ${feed.provider} de « ${lodging.name} » indique des dates occupées (${dates}) qui chevauchent une réservation confirmée sur balaruc.fr. Aucune réservation n’a été annulée. Merci de vérifier les deux calendriers.`
    });
  }
}

export async function syncDueFeeds(mail: MailService, now = new Date()): Promise<void> {
  const due = { OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lte: new Date(now.getTime() - ICAL_SYNC_EVERY_MS) } }] };
  const feeds = await prisma.icalFeed.findMany({
    where: { ...due, establishment: { archivedAt: null } },
    orderBy: { lastAttemptAt: { sort: "asc", nulls: "first" } },
    take: 50
  });
  for (const feed of feeds) {
    try {
      const claimed = await prisma.icalFeed.updateMany({ where: { id: feed.id, ...due }, data: { lastAttemptAt: now } });
      if (claimed.count) await syncFeed(mail, feed, now);
    } catch (e) {
      console.error(`[ical] flux ${feed.id} : ${mailErrorText(e)}`);
    }
  }
}

export function startIcalSync(mail: MailService): void {
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    syncDueFeeds(mail)
      .catch((e: unknown) => console.error("[ical]", mailErrorText(e)))
      .finally(() => (running = false));
  };
  run();
  setInterval(run, 10 * 60 * 1000).unref();
}

async function conflicts(establishmentId?: string) {
  const rows = await prisma.icalConflict.findMany({
    where: { booking: { status: "CONFIRMED", endDate: { gt: new Date() } }, ...(establishmentId ? { feed: { establishmentId } } : {}) },
    orderBy: { startDate: "asc" },
    take: 200,
    select: {
      id: true,
      startDate: true,
      endDate: true,
      feed: { select: { provider: true, establishment: { select: { name: true } } } },
      booking: { select: { startDate: true, endDate: true } }
    }
  });
  return rows
    .filter((r) => r.startDate < r.booking.endDate && r.endDate > r.booking.startDate)
    .map((r) => ({
      id: r.id,
      provider: r.feed.provider,
      lodgingName: r.feed.establishment.name,
      startDate: utcYmd(r.startDate),
      endDate: utcYmd(r.endDate),
      bookingStart: utcYmd(r.booking.startDate),
      bookingEnd: utcYmd(r.booking.endDate)
    }));
}

const feedView = {
  id: true, provider: true, lastSyncAt: true, lastAttemptAt: true, lastError: true, _count: { select: { blocks: true } }
} as const;
const toView = <T extends { _count: { blocks: number } }>({ _count, ...f }: T) => ({ ...f, blocks: _count.blocks });

export class IcalService {
  constructor(private readonly mail: MailService) {}

  private async lodging(id: string) {
    const row = await prisma.establishment.findUnique({ where: { id }, select: { rentalKind: true, archivedAt: true } });
    if (!row) throw new AppError("NOT_FOUND", 404);
    if (row.archivedAt || row.rentalKind !== "FURNISHED_TOURISM") throw new AppError("ICAL_UNAVAILABLE", 409);
  }

  private async feed(establishmentId: string, id: string) {
    const feed = await prisma.icalFeed.findFirst({ where: { id, establishmentId } });
    if (!feed) throw new AppError("NOT_FOUND", 404);
    return feed;
  }

  async overview(establishmentId: string) {
    const [feeds, exp, found] = await Promise.all([
      prisma.icalFeed.findMany({ where: { establishmentId }, orderBy: { createdAt: "asc" }, take: MAX_FEEDS, select: feedView }),
      prisma.icalExport.findUnique({ where: { establishmentId }, select: { createdAt: true } }),
      conflicts(establishmentId)
    ]);
    return { feeds: feeds.map(toView), exportCreatedAt: exp?.createdAt ?? null, conflicts: found };
  }

  async addFeed(establishmentId: string, raw: string) {
    let parsed: ReturnType<typeof parseIcalUrl>;
    try {
      parsed = parseIcalUrl(raw);
    } catch {
      throw new AppError("ICAL_URL_REFUSED", 400);
    }
    await this.lodging(establishmentId);
    const feed = await prisma.$transaction(async (tx) => {
      await lockLodging(tx, establishmentId);
      const rows = await tx.icalFeed.findMany({ where: { establishmentId }, select: { url: true }, take: MAX_FEEDS });
      if (rows.some((r) => r.url === parsed.url)) throw new AppError("ICAL_DUPLICATE", 409);
      if (rows.length >= MAX_FEEDS) throw new AppError("ICAL_TOO_MANY", 409);
      return tx.icalFeed.create({ data: { establishmentId, ...parsed } });
    });
    return this.sync(establishmentId, feed.id);
  }

  async sync(establishmentId: string, id: string) {
    await this.lodging(establishmentId);
    await syncFeed(this.mail, await this.feed(establishmentId, id));
    const row = await prisma.icalFeed.findUnique({ where: { id }, select: feedView });
    if (!row) throw new AppError("NOT_FOUND", 404);
    return toView(row);
  }

  async removeFeed(establishmentId: string, id: string) {
    await prisma.$transaction(async (tx) => {
      await lockLodging(tx, establishmentId);
      const { count } = await tx.icalFeed.deleteMany({ where: { id, establishmentId } });
      if (!count) throw new AppError("NOT_FOUND", 404);
    });
    return { ok: true as const };
  }

  /** Le jeton n’est montré qu’une fois ; en créer un autre révoque le précédent. */
  async createExport(establishmentId: string) {
    await this.lodging(establishmentId);
    const { token, hash } = makeSetupToken();
    await prisma.icalExport.upsert({
      where: { establishmentId },
      create: { establishmentId, tokenHash: hash },
      update: { tokenHash: hash, createdAt: new Date() }
    });
    return { path: `/api/public/ical/${token}.ics` };
  }

  async revokeExport(establishmentId: string) {
    await prisma.icalExport.deleteMany({ where: { establishmentId } });
    return { ok: true as const };
  }

  async exportFeed(file: string) {
    const token = /^([a-f0-9]{64})\.ics$/.exec(file)?.[1];
    const row = token
      ? await prisma.icalExport.findUnique({ where: { tokenHash: hashSetupToken(token) }, select: { establishmentId: true, establishment: { select: { archivedAt: true } } } })
      : null;
    if (!row || row.establishment.archivedAt) throw new AppError("NOT_FOUND", 404);
    const ranges = await prisma.booking.findMany({
      where: { establishmentId: row.establishmentId, status: "CONFIRMED", endDate: { gt: new Date(Date.now() - 86_400_000) } },
      orderBy: { startDate: "asc" },
      take: 2000,
      select: { id: true, startDate: true, endDate: true }
    });
    return buildIcal(ranges);
  }

  allConflicts() {
    return conflicts();
  }
}
