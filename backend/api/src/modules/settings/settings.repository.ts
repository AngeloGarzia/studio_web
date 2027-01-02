import type { PrismaClient, SiteSettings } from "@prisma/client";
import { currentEstablishmentId, optionalEstablishmentId } from "../../shared/establishmentContext.js";

export interface SettingsRepository {
  findFirst(): Promise<SiteSettings | null>;
  /** Renvoie null hors contexte logement, pour les e-mails de compte. */
  findForMail?(): Promise<SiteSettings | null>;
  create(data: { studioName: string } & Record<string, unknown>): Promise<SiteSettings>;
  update(id: string, data: Record<string, unknown>): Promise<SiteSettings>;
}

export class PrismaSettingsRepository implements SettingsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  findFirst() {
    return this.prisma.siteSettings.findUnique({ where: { establishmentId: currentEstablishmentId() } });
  }

  async findForMail() {
    const establishmentId = optionalEstablishmentId();
    return establishmentId ? this.prisma.siteSettings.findUnique({ where: { establishmentId } }) : null;
  }

  create(data: { studioName: string } & Record<string, unknown>) {
    return this.prisma.siteSettings.create({
      data: { ...data, establishmentId: currentEstablishmentId() } as never
    });
  }

  update(id: string, data: Record<string, unknown>) {
    return this.prisma.siteSettings.update({ where: { id }, data: data as never });
  }
}
