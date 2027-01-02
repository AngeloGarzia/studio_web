import { Prisma } from "@prisma/client";
import { prisma } from "../../infra/db.js";
import { getEnv } from "../../config/env.js";
import { AppError } from "../../shared/http.js";
import { lockLodging } from "../../shared/lodgingLock.js";
import { utcYmd } from "../../shared/parisDate.js";
import { hashSetupToken, makeSetupToken } from "../../shared/password.js";
import type { MailService } from "../mail/mail.service.js";
import { mailErrorText } from "../mail/mailOutbox.js";
import { fetchIcal, IcalError, parseIcalUrl } from "./icalFetch.js";
import { isSealed, keyedHash, seal, sha256, unseal } from "../../shared/secretBox.js";
import { buildIcal, exportUid, parisDay, parseIcal, type IcalEvent, type IcalWarning } from "./icalFormat.js";

export const ICAL_SYNC_EVERY_MS = 60 * 60 * 1000;
const MAX_FEEDS = 5;
const DAY = 86_400_000;
const REALERT_MS = 7 * DAY;
const ECHO_GRACE_MS = 2 * DAY;

type Feed = { id: string; establishmentId: string; url: string; provider: string; lastError?: string | null; lastSyncAt?: Date | null; urlHash?: string | null };
type Span = [number, number];
type Echo = { s: number; e: number; gone?: number };
type Snapshot = { id: string; at: number; nights: number; cumulative?: number; lost: Span[]; warnings: IcalWarning[]; events: Array<[string, number, number, boolean, string?]> };
type Range = { startDate: Date; endDate: Date };

const PURPOSE = "ical-url";
const sealed = (url: string) => ({ url: seal(PURPOSE, url), urlHash: keyedHash(PURPOSE, url) });
const open = (url: string) => (isSealed(url) ? unseal(PURPOSE, url) : url);

/**
 * Les plateformes renvoient nos dates exportées sous un libellé générique, parfois fusionnées.
 * Une plage locale entièrement couverte est un écho : seules les nuits restantes sont importées.
 */
function withoutEcho(e: IcalEvent, local: Range[], today: number, seen: Range[] = []): IcalEvent[] {
  if (e.ours) return [];
  if (!e.generic) return [e];
  const covered = local
    // Une plateforme peut rogner un séjour en cours au jour même.
    .filter((b) => +b.endDate > +e.start && +b.endDate <= +e.end && (+b.startDate >= +e.start || (+b.startDate < today && +e.start <= today)))
    .sort((a, b) => +a.startDate - +b.startDate);
  if (!covered.length) return [e];
  seen.push(...covered);
  const out: IcalEvent[] = [];
  let cursor = +e.start;
  const push = (to: number) => {
    if (to > cursor && to > today) out.push({ ...e, uid: `${e.uid}:${cursor}`, start: new Date(cursor), end: new Date(to) });
  };
  for (const b of covered) {
    push(+b.startDate);
    cursor = Math.max(cursor, +b.endDate);
  }
  push(+e.end);
  return out;
}

function nights(ranges: Array<[number, number]>, today: number): Set<number> {
  const out = new Set<number>();
  for (const [s, e] of ranges) for (let t = Math.max(s, today); t < e; t += DAY) out.add(t);
  return out;
}

function spans(set: Set<number>): Span[] {
  const out: Span[] = [];
  for (const t of [...set].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && last[1] === t) last[1] = t + DAY;
    else out.push([t, t + DAY]);
  }
  return out;
}

/** Même annonce Airbnb quel que soit le domaine ou le jeton. */
const feedIdentity = (url: string) => /airbnb\.[^/]+\/calendar\/ical\/(\d+)\.ics/.exec(url)?.[1] ?? url;

async function sharedElsewhere(feed: Feed): Promise<boolean> {
  let mine: string;
  try { mine = feedIdentity(open(feed.url)); } catch { return false; }
  const others = await prisma.icalFeed.findMany({
    where: { provider: feed.provider, establishmentId: { not: feed.establishmentId }, establishment: { archivedAt: null } },
    select: { url: true, urlHash: true },
    take: 5000
  });
  return others.some((o) => {
    if (o.urlHash && o.urlHash === feed.urlHash) return true;
    try { return feedIdentity(open(o.url)) === mine; } catch { return false; }
  });
}

/** Un identifiant exporté par balaruc.fr qui n’appartient pas à ce logement. */
async function foreignExport(establishmentId: string, events: IcalEvent[]): Promise<boolean> {
  const ours = events.filter((e) => e.source);
  if (!ours.length) return false;
  const where = { establishmentId, endDate: { gte: new Date(Math.min(...ours.map((e) => +e.start)) - 366 * DAY) } };
  const [a, b] = await Promise.all([
    prisma.booking.findMany({ where, select: { id: true }, take: 5000 }),
    prisma.calendarBlock.findMany({ where: { ...where, icalFeedId: null }, select: { id: true }, take: 5000 })
  ]);
  const known = new Set([...a, ...b].map((x) => exportUid(x.id)));
  if (ours.every((e) => known.has(e.source!))) return false;
  // Un blocage manuel supprimé ici n’est plus connu : seul un identifiant retrouvé ailleurs compte.
  const elsewhere = { establishmentId: { not: establishmentId }, endDate: { in: ours.map((e) => e.end) } };
  const [c, d] = await Promise.all([
    prisma.booking.findMany({ where: elsewhere, select: { id: true }, take: 5000 }),
    prisma.calendarBlock.findMany({ where: { ...elsewhere, icalFeedId: null }, select: { id: true }, take: 5000 })
  ]);
  const foreign = new Set([...c, ...d].map((x) => exportUid(x.id)));
  return ours.some((e) => foreign.has(e.source!));
}

async function notifyOwners(mail: MailService, establishmentId: string, event: string, text: (name: string) => { subject: string; text: string }) {
  const lodging = await prisma.establishment.findUnique({
    where: { id: establishmentId },
    select: { name: true, owners: { select: { owner: { select: { email: true, user: { select: { email: true } } } } } } }
  });
  if (!lodging) return;
  const recipients = new Set([getEnv().ADMIN_EMAIL, ...lodging.owners.map((l) => l.owner.email?.trim() || l.owner.user?.email || "")].filter(Boolean));
  for (const to of recipients) mail.notifyNotice({ to, ...text(lodging.name), event });
}

const changed = () => new AppError("ICAL_SNAPSHOT_CHANGED", 409);

/** Alerte de suspension, dédupliquée par semaine écoulée depuis le début de la suspension. */
async function notifyHeld(
  mail: MailService,
  feed: Pick<Feed, "id" | "provider" | "establishmentId">,
  hold: { nights: number; since: number },
  now: Date
): Promise<void> {
  const period = Math.floor((+now - hold.since) / REALERT_MS);
  await notifyOwners(mail, feed.establishmentId, `ical-held:${feed.id}:${hold.since}:${period}`, (name) => ({
    subject: `Synchronisation suspendue : ${name}`,
    text: `Le calendrier ${feed.provider} de « ${name} » ne contient plus ${hold.nights} nuit(s) occupée(s) à venir. Par précaution, ces dates restent bloquées sur balaruc.fr. Vérifiez le calendrier ${feed.provider}, puis confirmez la libération depuis la page Calendrier. Ce rappel revient chaque semaine tant que la suspension dure.`
  }));
}

/**
 * Rappel hebdomadaire des suspensions en cours, sans relire les flux :
 * un flux devenu illisible ne doit pas faire taire l’alerte pendant que P2 est gelée.
 */
export async function alertHeldFeeds(mail: MailService, now = new Date()): Promise<void> {
  const rows = await prisma.icalFeed.findMany({
    where: { heldSince: { not: null } },
    orderBy: { heldSince: "asc" },
    take: 500,
    select: { id: true, provider: true, establishmentId: true, heldSince: true, heldSnapshot: true }
  });
  for (const row of rows) {
    const snap = row.heldSnapshot as Snapshot | null;
    await notifyHeld(mail, row, { nights: snap?.nights ?? 0, since: +row.heldSince! }, now);
  }
}

/**
 * `acceptRelease` : identifiant de l’instantané vu, appliqué tel quel sans relire le flux.
 * `adminResolution` : résolution par l’admin, qui lève la garde « autre logement » sur P2.
 */
export async function syncFeed(mail: MailService, feed: Feed, now = new Date(), acceptRelease?: string, adminResolution = false): Promise<void> {
  const { establishmentId } = feed;
  let events: IcalEvent[];
  const warnings = new Set<IcalWarning>();
  if (acceptRelease) {
    const row = await prisma.icalFeed.findUnique({ where: { id: feed.id }, select: { heldSnapshot: true } });
    const snap = row?.heldSnapshot as Snapshot | null | undefined;
    if (!snap || snap.id !== acceptRelease) throw changed();
    events = snap.events.map(([uid, s, e, generic, source]) => ({ uid, start: new Date(s), end: new Date(e), generic, ...(source ? { ours: true, source } : {}) }));
    snap.warnings.forEach((w) => warnings.add(w));
  } else {
    await prisma.icalFeed.updateMany({ where: { id: feed.id }, data: { lastAttemptAt: now, ...(isSealed(feed.url) ? {} : sealed(feed.url)) } });
    try {
      let url: string;
      try {
        url = open(feed.url);
      } catch {
        throw new IcalError("ICAL_URL_UNREADABLE");
      }
      events = parseIcal(await fetchIcal(url), now, warnings);
    } catch (e) {
      // Les blocs déjà importés restent en place.
      const lastError = e instanceof IcalError ? e.message : "ICAL_UNREACHABLE";
      await prisma.icalFeed.updateMany({ where: { id: feed.id }, data: { lastError } });
      const unreadable = lastError === "ICAL_TRUNCATED" || lastError === "ICAL_INVALID";
      if (feed.lastSyncAt && unreadable) {
        await notifyOwners(mail, establishmentId, `ical-broken:${feed.id}:${feed.lastSyncAt.getTime()}`, (name) => ({
          subject: `Calendrier illisible : ${name}`,
          text: `Le calendrier ${feed.provider} de « ${name} » a été reçu incomplet ou illisible. Les dates déjà importées restent bloquées sur balaruc.fr et la synchronisation sera retentée. Si le problème persiste, vérifiez le lien depuis la page Calendrier.`
        }));
      } else if (!feed.lastSyncAt && (unreadable || lastError === "ICAL_TOO_LARGE")) {
        const env = getEnv();
        const lodging = await prisma.establishment.findUnique({ where: { id: establishmentId }, select: { name: true } });
        mail.notifyNotice({
          to: env.MAIL_ADMIN_TO || env.ADMIN_EMAIL,
          subject: `Première synchronisation iCal illisible : ${lodging?.name ?? ""}`,
          text: `Le calendrier ${feed.provider} ajouté pour « ${lodging?.name ?? ""} » n’a jamais pu être lu (${lastError}). Aucune date n’a été importée. Vérifiez le format du flux de cette plateforme.`,
          event: `ical-first:${feed.id}`
        });
      }
      return;
    }
  }
  const elsewhere = (await sharedElsewhere(feed)) || (await foreignExport(establishmentId, events));
  const today = parisDay(now);
  let held: { nights: number; since: number } | null = null;
  let outdated = false;
  const fresh = await prisma.$transaction(
    async (tx) => {
      await lockLodging(tx, establishmentId);
      const state = await tx.icalFeed.findUnique({ where: { id: feed.id }, select: { heldSince: true, heldSnapshot: true, echoes: true, guardSpans: true } });
      if (!state) return [];
      const confirmed = await tx.booking.findMany({
        where: { establishmentId, status: "CONFIRMED", endDate: { gt: new Date(today) } },
        select: { id: true, startDate: true, endDate: true, platform: true }
      });
      const manual = await tx.calendarBlock.findMany({
        where: { establishmentId, icalFeedId: null, endDate: { gt: new Date(today) } },
        select: { startDate: true, endDate: true }
      });
      const exported = Boolean(await tx.icalExport.findUnique({ where: { establishmentId }, select: { establishmentId: true } }));
      // Booking emploie le même libellé pour ses propres réservations : l’écho suppose un export actif.
      const local = feed.provider === "Airbnb" || exported ? [...confirmed, ...manual] : [];
      const seen: Range[] = [];
      const kept = events.filter((e) => +e.end > today).flatMap((e) => withoutEcho(e, local, today, seen));
      const pair = (r: Range): Span => [+r.startDate, +r.endDate];

      // Écho d’une plage annulée depuis : encore importé par prudence, hors garde-fou pendant 48 h.
      const isLocal = (x: Echo) => local.some((l) => +l.startDate === x.s && +l.endDate === x.e);
      const stale = ((state.echoes ?? []) as Echo[])
        .filter((x) => x.e > today && !isLocal(x))
        .map((x) => ({ ...x, gone: x.gone ?? +now }))
        .filter((x) => +now - x.gone < ECHO_GRACE_MS);
      const echoes = new Map<string, Echo>(stale.map((x) => [`${x.s}:${x.e}`, x]));
      for (const l of seen) echoes.set(`${+l.startDate}:${+l.endDate}`, { s: +l.startDate, e: +l.endDate });

      const existing = new Map((await tx.calendarBlock.findMany({ where: { icalFeedId: feed.id } })).map((b) => [b.icalUid!, b]));
      const wanted = new Set(kept.map((e) => e.uid));
      const gone = [...existing.values()].filter((b) => !wanted.has(b.icalUid!));
      // Mesure en nuits, indépendante des UID : un raccourcissement compte comme une disparition.
      const ignored = nights([...local.map(pair), ...stale.map((x): Span => [x.s, x.e])], today);
      const before = new Set([...nights([...existing.values()].map(pair), today)].filter((t) => !ignored.has(t)));
      const after = nights(kept.map((e) => [+e.start, +e.end]), today);
      const lost = new Set([...before].filter((t) => !after.has(t)));
      const lostSpans = spans(lost);
      // Base du garde-fou : nuits futures hors ignorées, initialisée à l’existant.
      // Elle ne recule pas à chaque synchro acceptée (union), sinon une érosion
      // de quelques nuits à la fois ne suspendrait jamais.
      const guard = state.guardSpans ? nights(state.guardSpans as Span[], today) : before;
      const guardMeasured = new Set([...guard].filter((t) => !ignored.has(t)));
      const cumulativeLost = [...guardMeasured].filter((t) => !after.has(t)).length;
      const suspicious =
        lost.size > 0 &&
        (lost.size === before.size ||
          (lost.size >= 3 && lost.size * 2 > before.size) ||
          (cumulativeLost >= 3 && cumulativeLost * 2 > guardMeasured.size));
      const snapId = sha256(JSON.stringify([lostSpans, spans(after)]));
      const seenSnap = state.heldSnapshot as Snapshot | null;
      if (acceptRelease) {
        if (seenSnap?.id !== acceptRelease) throw changed();
        outdated = suspicious && snapId !== acceptRelease;
      }
      if (suspicious && (!acceptRelease || outdated)) {
        const since = state.heldSince ?? now;
        held = { nights: lost.size, since: +since };
        const snapshot: Snapshot = {
          id: snapId, at: outdated ? seenSnap!.at : +now, nights: lost.size, cumulative: cumulativeLost, lost: lostSpans, warnings: [...warnings],
          events: events.map((e) => (e.source ? [e.uid, +e.start, +e.end, e.generic, e.source] : [e.uid, +e.start, +e.end, e.generic]))
        };
        await tx.icalFeed.update({ where: { id: feed.id }, data: { lastError: "ICAL_SUSPICIOUS", heldSince: since, heldSnapshot: snapshot as Prisma.InputJsonValue } });
        return [];
      }
      if (gone.length) await tx.calendarBlock.deleteMany({ where: { id: { in: gone.map((b) => b.id) } } });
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
      await tx.icalFeed.update({
        where: { id: feed.id },
        data: {
          lastSyncAt: acceptRelease ? new Date((state.heldSnapshot as Snapshot).at) : now,
          lastError: elsewhere ? "ICAL_OTHER_LODGING" : [...warnings][0] ?? null,
          heldSince: null, heldSnapshot: Prisma.DbNull, echoes: [...echoes.values()],
          // Synchro acceptée : la base garde l’union. Confirmation : elle repart de l’instantané confirmé.
          guardSpans: spans(acceptRelease ? after : new Set([...guard, ...after])) as Prisma.InputJsonValue
        }
      });
      // P2 : un flux non vide, propre à ce logement et relu à l’instant vaut mise à jour.
      // La résolution d’une suspension aussi, même instantané vide : le délai gelé repart
      // de zéro. La garde « autre logement » ne cède que devant une résolution admin.
      // Dans les deux cas, un autre flux encore suspendu maintient le gel.
      const cleanSync = events.length > 0 && !elsewhere && !acceptRelease;
      const resolution = Boolean(state.heldSince) && (adminResolution || !elsewhere);
      if (cleanSync || resolution) {
        const otherHeld = await tx.icalFeed.count({
          where: { establishmentId, id: { not: feed.id }, heldSince: { not: null } }
        });
        if (!otherHeld) {
          await tx.establishment.update({ where: { id: establishmentId }, data: { calendarUpdatedAt: now, calendarReminderCount: 0, calendarReminderAt: null } });
        }
      }
      return [...overlaps.values()].filter((o) => !known.has(o.bookingId));
    },
    { timeout: 20_000 }
  );
  // La liste a changé depuis l’affichage : la nouvelle est enregistrée pour être relue.
  if (outdated) throw changed();
  const hold = held as { nights: number; since: number } | null;
  if (hold) await notifyHeld(mail, feed, hold, now);
  if (!fresh.length) return;
  const dates = fresh.map((o) => `du ${utcYmd(o.startDate)} au ${utcYmd(o.endDate)}`).join(", ");
  await notifyOwners(mail, establishmentId, `ical-conflict:${feed.id}:${now.getTime()}`, (name) => ({
    subject: `Conflit de calendrier : ${name}`,
    text: `Le calendrier ${feed.provider} de « ${name} » indique des dates occupées (${dates}) qui chevauchent une réservation confirmée sur balaruc.fr. Aucune réservation n’a été annulée. Merci de vérifier les deux calendriers.`
  }));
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
  id: true, provider: true, lastSyncAt: true, lastAttemptAt: true, lastError: true, heldSnapshot: true, _count: { select: { blocks: true } }
} as const;
function toView<T extends { _count: { blocks: number }; heldSnapshot: unknown }>({ _count, heldSnapshot, ...f }: T) {
  const snap = heldSnapshot as Snapshot | null;
  const release = snap
    ? {
        id: snap.id,
        nights: snap.nights,
        cumulativeNights: snap.cumulative ?? snap.nights,
        rangesTotal: snap.lost.length,
        ranges: snap.lost.slice(0, 50).map(([s, e]) => ({ startDate: utcYmd(new Date(s)), endDate: utcYmd(new Date(e)) }))
      }
    : null;
  return { ...f, blocks: _count.blocks, release };
}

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
      const rows = await tx.icalFeed.findMany({ where: { establishmentId }, select: { url: true, urlHash: true }, take: MAX_FEEDS });
      const secret = sealed(parsed.url);
      if (rows.some((r) => r.urlHash === secret.urlHash || r.url === parsed.url)) throw new AppError("ICAL_DUPLICATE", 409);
      if (rows.length >= MAX_FEEDS) throw new AppError("ICAL_TOO_MANY", 409);
      return tx.icalFeed.create({ data: { establishmentId, provider: parsed.provider, ...secret } });
    });
    return this.sync(establishmentId, feed.id);
  }

  async sync(establishmentId: string, id: string, acceptRelease?: string | boolean) {
    if (acceptRelease === true) throw changed();
    // Confirmer une libération reste possible sur un logement archivé ou mensuel :
    // seule la synchro ordinaire exige un logement saisonnier actif.
    if (typeof acceptRelease !== "string") await this.lodging(establishmentId);
    const feed = await this.feed(establishmentId, id);
    await syncFeed(this.mail, feed, new Date(), acceptRelease || undefined);
    const row = await prisma.icalFeed.findUnique({ where: { id }, select: feedView });
    if (!row) throw new AppError("NOT_FOUND", 404);
    return toView(row);
  }

  async removeFeed(establishmentId: string, id: string) {
    await prisma.$transaction(async (tx) => {
      await lockLodging(tx, establishmentId);
      const feed = await tx.icalFeed.findFirst({ where: { id, establishmentId }, select: { heldSince: true } });
      if (!feed) throw new AppError("NOT_FOUND", 404);
      await tx.icalFeed.delete({ where: { id } });
      // Supprimer le dernier flux suspendu lève le gel P2, comme une résolution.
      if (feed.heldSince) {
        const otherHeld = await tx.icalFeed.count({ where: { establishmentId, heldSince: { not: null } } });
        if (!otherHeld) {
          await tx.establishment.update({
            where: { id: establishmentId },
            data: { calendarUpdatedAt: new Date(), calendarReminderCount: 0, calendarReminderAt: null }
          });
        }
      }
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
    // Réservations confirmées et blocages manuels, sans motif. Les blocs importés ne sont pas réexportés.
    const query = {
      where: { establishmentId: row.establishmentId, endDate: { gt: new Date(parisDay(new Date())) } },
      orderBy: { startDate: "asc" as const },
      select: { id: true, startDate: true, endDate: true }
    };
    const [bookings, manual] = await Promise.all([
      prisma.booking.findMany({ ...query, take: 2000, where: { ...query.where, status: "CONFIRMED" } }),
      prisma.calendarBlock.findMany({ ...query, take: 2000, where: { ...query.where, icalFeedId: null } })
    ]);
    return buildIcal([...bookings, ...manual].sort((a, b) => +a.startDate - +b.startDate));
  }

  allConflicts() {
    return conflicts();
  }

  /** Toutes les suspensions en cours, quel que soit le logement (archivé ou mensuel compris). */
  async heldFeeds() {
    const rows = await prisma.icalFeed.findMany({
      where: { heldSince: { not: null } },
      orderBy: { heldSince: "asc" },
      take: 200,
      select: { ...feedView, establishmentId: true, heldSince: true, establishment: { select: { name: true } } }
    });
    return rows.map(({ establishment, ...row }) => ({ ...toView(row), lodgingName: establishment.name }));
  }

  /** Résolution admin par flux, sans logement courant ni condition d’activité. */
  async resolveHeld(id: string, acceptRelease: string) {
    const feed = await prisma.icalFeed.findUnique({ where: { id } });
    if (!feed) throw new AppError("NOT_FOUND", 404);
    await syncFeed(this.mail, feed, new Date(), acceptRelease, true);
    const row = await prisma.icalFeed.findUnique({
      where: { id },
      select: { ...feedView, establishmentId: true, heldSince: true, establishment: { select: { name: true } } }
    });
    if (!row) throw new AppError("NOT_FOUND", 404);
    const { establishment, ...rest } = row;
    return { ...toView(rest), lodgingName: establishment.name };
  }
}
