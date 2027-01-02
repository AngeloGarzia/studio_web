import { createHash } from "node:crypto";
import { parisTodayYmd } from "../../shared/parisDate.js";
import { IcalError } from "./icalFetch.js";

const DAY = 86_400_000;
const MAX_EVENTS = 2000;
const HORIZON_MS = 3 * 366 * DAY;
/** Un événement importé couvre au plus un an à venir. */
const MAX_SPAN_MS = 366 * DAY;
const MAX_OCCURRENCES = 400;

export type IcalWarning = "ICAL_RRULE_PARTIAL" | "ICAL_SPAN_CAPPED";
export type IcalEvent = { uid: string; start: Date; end: Date; generic: boolean; ours?: boolean; source?: string };

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const parisDay = (now: Date) => new Date(`${parisTodayYmd(now)}T00:00:00Z`).getTime();

type Prop = { value: string; tz?: string };

function zoneOffset(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(instant);
  const n = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second")) - instant;
}

/** Jour calendaire à Paris. Une date seule ou une heure flottante est déjà locale. */
function parseDate(p: Prop | undefined): number {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z?))?$/.exec(p?.value.trim() ?? "");
  if (!m) throw new IcalError("ICAL_INVALID");
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map((v) => Number(v ?? 0)) as [number, number, number, number, number, number];
  const wall = Date.UTC(y, mo - 1, d);
  const date = new Date(wall);
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d || h > 23 || mi > 59 || s > 60) throw new IcalError("ICAL_INVALID");
  const local = wall + ((h * 60 + mi) * 60 + s) * 1000;
  if (m[7]) return parisDay(new Date(local));
  if (m[4] && p?.tz) {
    try {
      const guess = local - zoneOffset(local, p.tz);
      return parisDay(new Date(local - zoneOffset(guess, p.tz)));
    } catch {
      return wall; // Fuseau inconnu (nom Windows) : jour écrit.
    }
  }
  return wall;
}

function durationDays(value: string): number {
  const m = /^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim().toUpperCase());
  if (!m) throw new IcalError("ICAL_INVALID");
  const [w, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0)) as [number, number, number, number, number];
  return w * 7 + d + Math.floor((h * 3600 + mi * 60 + s) / 86400);
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

/** Occurrences d’une RRULE simple ; null si la règle sort de ce périmètre. */
function occurrences(rule: string, start: number, from: number, to: number): number[] | null {
  const r = Object.fromEntries(rule.toUpperCase().split(";").filter(Boolean).map((kv) => kv.split("=") as [string, string]));
  const freq = r.FREQ;
  if (!freq || !["DAILY", "WEEKLY", "MONTHLY", "YEARLY"].includes(freq)) return null;
  if (Object.keys(r).some((k) => !["FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY", "WKST"].includes(k))) return null;
  const interval = Number(r.INTERVAL ?? 1);
  const count = r.COUNT ? Number(r.COUNT) : Infinity;
  if (!Number.isInteger(interval) || interval < 1 || interval > 1000 || !(count >= 1)) return null;
  let until = to;
  if (r.UNTIL) {
    try { until = Math.min(to, parseDate({ value: r.UNTIL })); } catch { return null; }
  }
  const byday = r.BYDAY ? r.BYDAY.split(",").map((d) => WEEKDAYS.indexOf(d)) : null;
  if (byday && (freq !== "WEEKLY" || byday.includes(-1))) return null;
  const base = new Date(start);
  const monday = start - ((base.getUTCDay() + 6) % 7) * DAY;
  const offsets = byday ? [...new Set(byday.map((d) => (d + 6) % 7))].sort((a, b) => a - b) : [];
  const period = (i: number): number[] => {
    const k = i * interval;
    if (freq === "DAILY") return [start + k * DAY];
    if (freq === "WEEKLY") return byday ? offsets.map((o) => monday + (k * 7 + o) * DAY) : [start + k * 7 * DAY];
    const months = base.getUTCMonth() + (freq === "MONTHLY" ? k : k * 12);
    const t = new Date(Date.UTC(base.getUTCFullYear(), months, base.getUTCDate()));
    return t.getUTCDate() === base.getUTCDate() ? [t.getTime()] : [];
  };
  const out: number[] = [];
  let seen = 0;
  const approx = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 }[freq]! * DAY * interval;
  for (let i = count === Infinity ? Math.max(0, Math.floor((from - start) / approx) - 1) : 0, guard = 0; guard < 5000; i++, guard++) {
    const list = period(i);
    if (list.length && list[0]! > until) break;
    for (const t of list) {
      if (t < start) continue;
      if (t > until || seen++ >= count) return out;
      if (t >= from) out.push(t);
      if (out.length >= MAX_OCCURRENCES) return out;
    }
  }
  return out;
}

/** Ne retient que les dates : titres et descriptions ne sont jamais conservés. Un flux mal formé est refusé en entier. */
export function parseIcal(text: string, now = new Date(), warnings = new Set<IcalWarning>()): IcalEvent[] {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r?\n[ \t]/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0]?.toUpperCase() !== "BEGIN:VCALENDAR" || lines[lines.length - 1]?.toUpperCase() !== "END:VCALENDAR") {
    throw new IcalError("ICAL_INVALID");
  }
  const today = parisDay(now);
  const horizon = today + HORIZON_MS;
  const events = new Map<string, IcalEvent>();
  const overridden = new Set<string>();
  const raw: Array<{ e: Record<string, Prop>; ex: Prop[] }> = [];
  let current: { e: Record<string, Prop>; ex: Prop[] } | null = null;
  let nested = 0;
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (!current) {
      if (upper === "BEGIN:VEVENT") current = { e: {}, ex: [] };
      continue;
    }
    if (upper.startsWith("BEGIN:")) nested++;
    else if (nested && upper.startsWith("END:")) nested--;
    else if (nested) continue;
    else if (upper === "END:VEVENT") {
      if (raw.push(current) > MAX_EVENTS) throw new IcalError("ICAL_TOO_LARGE");
      current = null;
    } else {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const [name, ...params] = line.slice(0, colon).split(";");
      const tz = params.find((p) => p.toUpperCase().startsWith("TZID="))?.slice(5).replaceAll('"', "");
      const prop = { value: line.slice(colon + 1), tz };
      if (name!.toUpperCase() === "EXDATE") current.ex.push(...prop.value.split(",").map((value) => ({ value, tz })));
      else current.e[name!.toUpperCase()] = prop;
    }
  }
  if (current) throw new IcalError("ICAL_INVALID");
  for (const { e } of raw) if (e["RECURRENCE-ID"]) overridden.add(`${e.UID?.value}|${parseDate(e["RECURRENCE-ID"])}`);

  for (const { e, ex } of raw) {
    if (e.STATUS?.value.toUpperCase() === "CANCELLED") continue;
    const start = parseDate(e.DTSTART);
    let end = e.DTEND ? parseDate(e.DTEND) : start + (e.DURATION ? durationDays(e.DURATION.value) : 1) * DAY;
    if (end < start) throw new IcalError("ICAL_INVALID");
    if (end === start) {
      // Séjour horaire de moins d’un jour calendaire : la nuit est occupée.
      if (!e.DTEND || !e.DTSTART!.value.includes("T") || e.DTEND.value === e.DTSTART!.value) continue;
      end = start + DAY;
    }
    const span = end - start;
    const uidRaw = e.UID?.value || `${start}-${end}`;
    const summary = e.SUMMARY?.value.trim() ?? "";
    const generic = /^airbnb \(not available\)$/i.test(summary) || /^closed - not available$/i.test(summary);
    const ours = /@balaruc\.fr$/i.test(uidRaw);
    const add = (key: string, s: number) => {
      let f = s + span;
      if (f <= today || s > horizon) return;
      let from = s;
      if (f - Math.max(s, today) > MAX_SPAN_MS) {
        f = Math.max(s, today) + MAX_SPAN_MS;
        warnings.add("ICAL_SPAN_CAPPED");
      }
      if (f - from > MAX_SPAN_MS) from = f - MAX_SPAN_MS;
      const uid = hash(key);
      events.set(uid, { uid, start: new Date(from), end: new Date(f), generic, ours, ...(ours ? { source: uidRaw } : {}) });
      if (events.size > MAX_EVENTS) throw new IcalError("ICAL_TOO_LARGE");
    };
    if (e["RECURRENCE-ID"]) add(`${uidRaw}|${parseDate(e["RECURRENCE-ID"])}`, start);
    else if (!e.RRULE) add(uidRaw, start);
    else {
      const list = occurrences(e.RRULE.value, start, today - span, horizon);
      if (!list) {
        warnings.add("ICAL_RRULE_PARTIAL");
        add(uidRaw, start);
        continue;
      }
      const skip = new Set(ex.map((p) => parseDate(p)));
      for (const t of list) if (!skip.has(t) && !overridden.has(`${e.UID?.value}|${t}`)) add(`${uidRaw}|${t}`, t);
    }
  }
  return [...events.values()];
}

const icsDay = (d: Date) => d.toISOString().slice(0, 10).replaceAll("-", "");
export const exportUid = (id: string) => `${hash(`ical:${id}`).slice(0, 32)}@balaruc.fr`;

export function buildIcal(ranges: Array<{ id: string; startDate: Date; endDate: Date }>, now = new Date()): string {
  const stamp = `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//balaruc.fr//Calendrier//FR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...ranges.flatMap((r) => [
      "BEGIN:VEVENT",
      `UID:${exportUid(r.id)}`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${icsDay(r.startDate)}`,
      `DTEND;VALUE=DATE:${icsDay(r.endDate)}`,
      "SUMMARY:Indisponible",
      "END:VEVENT"
    ]),
    "END:VCALENDAR",
    ""
  ].join("\r\n");
}
