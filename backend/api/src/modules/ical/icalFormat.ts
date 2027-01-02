import { createHash } from "node:crypto";
import { IcalError } from "./icalFetch.js";

const DAY = 86_400_000;
const MAX_EVENTS = 2000;
const HORIZON_MS = 3 * 366 * DAY;

export type IcalEvent = { uid: string; start: Date; end: Date; generic: boolean };

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

function parseDate(value: string | undefined): Date {
  const m = /^(\d{4})(\d{2})(\d{2})(T\d{6}Z?)?$/.exec(value?.trim() ?? "");
  if (!m) throw new IcalError("ICAL_INVALID");
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) throw new IcalError("ICAL_INVALID");
  return d;
}

/** Ne retient que les dates : titres et descriptions ne sont jamais conservés. Un flux douteux est refusé en entier. */
export function parseIcal(text: string, now = new Date()): IcalEvent[] {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r?\n[ \t]/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines[0]?.toUpperCase() !== "BEGIN:VCALENDAR" || lines[lines.length - 1]?.toUpperCase() !== "END:VCALENDAR") {
    throw new IcalError("ICAL_INVALID");
  }
  const today = Math.floor(now.getTime() / DAY) * DAY;
  const events = new Map<string, IcalEvent>();
  let current: Record<string, string> | null = null;
  let nested = 0;
  let count = 0;
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (!current) {
      if (upper === "BEGIN:VEVENT") current = {};
      continue;
    }
    if (upper.startsWith("BEGIN:")) nested++;
    else if (nested && upper.startsWith("END:")) nested--;
    else if (nested) continue;
    else if (upper === "END:VEVENT") {
      if (++count > MAX_EVENTS) throw new IcalError("ICAL_TOO_LARGE");
      const e = current;
      current = null;
      if (e.STATUS?.toUpperCase() === "CANCELLED") continue;
      if (e.RRULE) throw new IcalError("ICAL_INVALID");
      const start = parseDate(e.DTSTART);
      const end = e.DTEND ? parseDate(e.DTEND) : new Date(start.getTime() + DAY);
      if (end < start) throw new IcalError("ICAL_INVALID");
      if (end.getTime() === start.getTime()) continue;
      if (end.getTime() <= today || start.getTime() > now.getTime() + HORIZON_MS) continue;
      const uid = hash(e.UID || `${start.getTime()}-${end.getTime()}`);
      events.set(uid, { uid, start, end, generic: /^airbnb \(not available\)$/i.test(e.SUMMARY ?? "") });
    } else {
      const colon = line.indexOf(":");
      if (colon > 0) current[line.slice(0, colon).split(";")[0]!.toUpperCase()] = line.slice(colon + 1);
    }
  }
  if (current) throw new IcalError("ICAL_INVALID");
  return [...events.values()];
}

const icsDay = (d: Date) => d.toISOString().slice(0, 10).replaceAll("-", "");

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
      `UID:${hash(`ical:${r.id}`).slice(0, 32)}@balaruc.fr`,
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
