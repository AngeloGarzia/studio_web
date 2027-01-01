import { inclusiveUtcNightKeys } from "../../shared/dates.js";
import { AppError } from "../../shared/http.js";
import type {
  ClearBlocksBody,
  CreateBlockBody,
  PublicCalendarQuery,
  UnblockDayBody,
  UpsertDayConfigBody
} from "./calendar.dto.js";
import type { CalendarRepository } from "./calendar.repository.js";
import { prisma } from "../../infra/db.js";
import { currentEstablishmentId } from "../../shared/establishmentContext.js";

async function touchCalendarFreshness() {
  await prisma.establishment.update({
    where: { id: currentEstablishmentId() },
    data: { calendarUpdatedAt: new Date(), calendarReminderCount: 0, calendarReminderAt: null }
  });
}

export class CalendarService {
  constructor(private readonly calendar: CalendarRepository) {}

  async getPublic(query: PublicCalendarQuery) {
    const fromDate = query.from
      ? new Date(query.from)
      : new Date(new Date().getFullYear(), new Date().getMonth() - 2, 1);
    const toDate = query.to
      ? new Date(query.to)
      : (() => {
          const d = new Date();
          d.setMonth(d.getMonth() + 24);
          return d;
        })();
    const raw = await this.calendar.findPublicWindow(fromDate, toDate);
    // Pas d’ids / statuts / raisons côté public : uniquement les plages occupées + tarifs jour.
    return {
      bookings: raw.bookings.map((b) => ({
        startDate: b.startDate,
        endDate: b.endDate
      })),
      blocks: raw.blocks.map((b) => ({
        startDate: b.startDate,
        endDate: b.endDate
      })),
      dayConfigs: raw.dayConfigs.map((d) => ({
        date: d.date,
        priceCents: d.priceCents,
        arrivalAllowed: d.arrivalAllowed,
        departureAllowed: d.departureAllowed,
        promoPercent: d.promoPercent,
        promoLabel: d.promoLabel
      }))
    };
  }

  async createBlock(body: CreateBlockBody) {
    const start = new Date(body.startDate);
    const end = new Date(body.endDate);
    if (end <= start) throw new AppError("INVALID_RANGE", 400);
    return this.calendar.withLodgingLock(async (calendar) => {
      const booking = await calendar.findOverlappingBooking(start, end);
      if (booking) throw new AppError("DATES_UNAVAILABLE", 409);
      const created = await calendar.createBlock({ startDate: start, endDate: end, reason: body.reason });
      await touchCalendarFreshness();
      return created;
    });
  }

  async deleteBlock(id: string) {
    await this.calendar.withLodgingLock(async (calendar) => {
      await calendar.deleteBlock(id);
    });
    await touchCalendarFreshness();
    return { ok: true as const };
  }

  async clearBlocks(body: ClearBlocksBody) {
    const start = new Date(body.startDate);
    const end = new Date(body.endDate);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) throw new AppError("INVALID_RANGE", 400);
    if (end <= start) throw new AppError("INVALID_RANGE", 400);
    const deleted = await this.calendar.withLodgingLock((calendar) => calendar.deleteBlocksOverlapping(start, end));
    if (deleted > 0) await touchCalendarFreshness();
    return { ok: true as const, deleted };
  }

  async unblockDay(body: UnblockDayBody) {
    const dayStart = new Date(`${body.day}T00:00:00.000Z`);
    if (isNaN(dayStart.getTime())) throw new AppError("INVALID_DAY", 400);
    const dayEnd = new Date(dayStart);
    dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);

    return this.calendar.withLodgingLock(async (calendar) => {
      const overlapping = await calendar.findBlocksOverlapping(dayStart, dayEnd);
      if (overlapping.length === 0) return { ok: true as const, updated: 0 };

      for (const blk of overlapping) {
        await calendar.deleteBlockOp(blk.id);
        if (blk.startDate < dayStart) {
          await calendar.createBlockOp({
            startDate: blk.startDate,
            endDate: dayStart,
            reason: blk.reason ?? undefined
          });
        }
        if (blk.endDate > dayEnd) {
          await calendar.createBlockOp({
            startDate: dayEnd,
            endDate: blk.endDate,
            reason: blk.reason ?? undefined
          });
        }
      }
      await touchCalendarFreshness();
      return { ok: true as const, updated: overlapping.length };
    });
  }

  async upsertDayConfig(body: UpsertDayConfigBody) {
    const fromDate = new Date(`${body.from}T00:00:00.000Z`);
    const toDate = new Date(`${body.to}T00:00:00.000Z`);
    if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) throw new AppError("INVALID_RANGE", 400);
    if (toDate < fromDate) throw new AppError("INVALID_RANGE", 400);
    if (fromDate.toISOString().slice(0, 10) !== body.from || toDate.toISOString().slice(0, 10) !== body.to) {
      throw new AppError("INVALID_RANGE", 400);
    }
    const spanDays = Math.round((toDate.getTime() - fromDate.getTime()) / 86_400_000) + 1;
    if (spanDays > 366) throw new AppError("INVALID_RANGE", 400);

    const nightKeys = inclusiveUtcNightKeys(body.from, body.to);
    if (nightKeys.length === 0) throw new AppError("INVALID_RANGE", 400);

    const results = await this.calendar.upsertDayConfigs(nightKeys, {
      priceCents: body.priceCents,
      arrivalAllowed: body.arrivalAllowed ?? true,
      departureAllowed: body.departureAllowed ?? true,
      promoPercent: body.promoPercent ?? null,
      promoLabel: body.promoLabel ?? null
    });
    await touchCalendarFreshness();
    return { ok: true as const, count: results.length };
  }
}
