import type { CalendarBlock, DayConfig, Prisma, PrismaClient } from "@prisma/client";
import { AppError } from "../../shared/http.js";
import { currentEstablishmentId } from "../../shared/establishmentContext.js";
import { lockLodging } from "../../shared/lodgingLock.js";

type DbClient = PrismaClient | Prisma.TransactionClient;

const importedBlock = () =>
  new AppError("ICAL_BLOCK", 409, "Ces dates viennent d’un calendrier externe. Libérez-les sur la plateforme d’origine ou supprimez le flux iCal.");

export interface CalendarRepository {
  withLodgingLock<T>(fn: (calendar: CalendarRepository) => Promise<T>): Promise<T>;
  findPublicWindow(
    fromDate: Date,
    toDate: Date
  ): Promise<{
    bookings: Array<{ id: string; startDate: Date; endDate: Date; status: string }>;
    blocks: Array<{ id: string; startDate: Date; endDate: Date; reason: string | null }>;
    dayConfigs: Array<{
      id: string;
      date: Date;
      priceCents: number;
      arrivalAllowed: boolean;
      departureAllowed: boolean;
      promoPercent: number | null;
      promoLabel: string | null;
    }>;
  }>;
  createBlock(data: { startDate: Date; endDate: Date; reason?: string }): Promise<CalendarBlock>;
  findOverlappingBooking(start: Date, end: Date): Promise<{ id: string } | null>;
  deleteBlock(id: string): Promise<void>;
  deleteBlocksOverlapping(start: Date, end: Date): Promise<number>;
  findBlocksOverlapping(
    dayStart: Date,
    dayEnd: Date
  ): Promise<Array<{ id: string; startDate: Date; endDate: Date; reason: string | null }>>;
  deleteBlockOp(id: string): Promise<unknown>;
  createBlockOp(data: { startDate: Date; endDate: Date; reason?: string }): Promise<unknown>;
  upsertDayConfigs(
    nightKeys: string[],
    data: {
      priceCents: number;
      arrivalAllowed: boolean;
      departureAllowed: boolean;
      promoPercent: number | null;
      promoLabel: string | null;
    }
  ): Promise<DayConfig[]>;
}

export class PrismaCalendarRepository implements CalendarRepository {
  constructor(private readonly prisma: DbClient) {}

  async withLodgingLock<T>(fn: (calendar: CalendarRepository) => Promise<T>): Promise<T> {
    if (!("$transaction" in this.prisma)) return fn(this);
    return this.prisma.$transaction(async (tx) => {
      await lockLodging(tx, currentEstablishmentId());
      return fn(new PrismaCalendarRepository(tx));
    });
  }

  async findPublicWindow(fromDate: Date, toDate: Date) {
    const [bookings, blocks, dayConfigs] = await Promise.all([
      this.prisma.booking.findMany({
        where: {
          establishmentId: currentEstablishmentId(),
          status: "CONFIRMED",
          startDate: { lt: toDate },
          endDate: { gt: fromDate }
        },
        select: { id: true, startDate: true, endDate: true, status: true }
      }),
      this.prisma.calendarBlock.findMany({
        where: { establishmentId: currentEstablishmentId(), startDate: { lt: toDate }, endDate: { gt: fromDate } },
        select: { id: true, startDate: true, endDate: true, reason: true }
      }),
      this.prisma.dayConfig.findMany({
        where: { establishmentId: currentEstablishmentId(), date: { gte: fromDate, lte: toDate } },
        select: {
          id: true,
          date: true,
          priceCents: true,
          arrivalAllowed: true,
          departureAllowed: true,
          promoPercent: true,
          promoLabel: true
        }
      })
    ]);
    return { bookings, blocks, dayConfigs };
  }

  createBlock(data: { startDate: Date; endDate: Date; reason?: string }) {
    return this.prisma.calendarBlock.create({ data: { ...data, establishmentId: currentEstablishmentId() } });
  }

  findOverlappingBooking(start: Date, end: Date) {
    return this.prisma.booking.findFirst({
      where: {
        establishmentId: currentEstablishmentId(),
        status: "CONFIRMED",
        startDate: { lt: end },
        endDate: { gt: start }
      },
      select: { id: true }
    });
  }

  private async assertNoImported(where: Prisma.CalendarBlockWhereInput) {
    const hit = await this.prisma.calendarBlock.findFirst({
      where: { ...where, establishmentId: currentEstablishmentId(), icalFeedId: { not: null } },
      select: { id: true }
    });
    if (hit) throw importedBlock();
  }

  async deleteBlock(id: string) {
    await this.assertNoImported({ id });
    const result = await this.prisma.calendarBlock.deleteMany({
      where: { id, establishmentId: currentEstablishmentId() }
    });
    if (result.count === 0) throw new AppError("NOT_FOUND", 404);
  }

  async deleteBlocksOverlapping(start: Date, end: Date) {
    await this.assertNoImported({ startDate: { lt: end }, endDate: { gt: start } });
    const result = await this.prisma.calendarBlock.deleteMany({
      where: { establishmentId: currentEstablishmentId(), startDate: { lt: end }, endDate: { gt: start } }
    });
    return result.count;
  }

  async findBlocksOverlapping(dayStart: Date, dayEnd: Date) {
    await this.assertNoImported({ startDate: { lt: dayEnd }, endDate: { gt: dayStart } });
    return this.prisma.calendarBlock.findMany({
      where: { establishmentId: currentEstablishmentId(), startDate: { lt: dayEnd }, endDate: { gt: dayStart } },
      select: { id: true, startDate: true, endDate: true, reason: true }
    });
  }

  deleteBlockOp(id: string) {
    return this.prisma.calendarBlock.delete({ where: { id } });
  }

  createBlockOp(data: { startDate: Date; endDate: Date; reason?: string }) {
    return this.prisma.calendarBlock.create({ data: { ...data, establishmentId: currentEstablishmentId() } });
  }

  upsertDayConfigs(
    nightKeys: string[],
    data: {
      priceCents: number;
      arrivalAllowed: boolean;
      departureAllowed: boolean;
      promoPercent: number | null;
      promoLabel: string | null;
    }
  ) {
    const establishmentId = currentEstablishmentId();
    const ops = nightKeys.map((ymd) =>
      this.prisma.dayConfig.upsert({
        where: {
          establishmentId_date: { establishmentId, date: new Date(`${ymd}T00:00:00.000Z`) }
        },
        create: {
          establishmentId,
          date: new Date(`${ymd}T00:00:00.000Z`),
          priceCents: data.priceCents,
          arrivalAllowed: data.arrivalAllowed,
          departureAllowed: data.departureAllowed,
          promoPercent: data.promoPercent,
          promoLabel: data.promoLabel
        },
        update: {
          priceCents: data.priceCents,
          arrivalAllowed: data.arrivalAllowed,
          departureAllowed: data.departureAllowed,
          promoPercent: data.promoPercent,
          promoLabel: data.promoLabel
        }
      })
    );
    if ("$transaction" in this.prisma) return this.prisma.$transaction(ops);
    return Promise.all(ops);
  }
}
