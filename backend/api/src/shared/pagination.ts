import { z } from "zod";

export const PAGE_SIZE = 100;
export const CHAT_PAGE_SIZE = 50;
export const PUBLIC_REVIEWS_PAGE_SIZE = 20;

export type Page = { take: number; skip: number };

const int = (min: number, max: number) =>
  z.string().regex(/^\d{1,7}$/).transform(Number).pipe(z.number().int().min(min).max(max)).optional();

/** Toute liste paginée est bornée, même sans paramètre. */
export function parsePage(query: unknown, size = PAGE_SIZE): Page {
  const { limit, offset } = z.object({ limit: int(1, size), offset: int(0, 1_000_000) }).parse(query ?? {});
  return { take: limit ?? size, skip: offset ?? 0 };
}

export const DEFAULT_PAGE: Page = { take: PAGE_SIZE, skip: 0 };

export type DateRange = { from: Date; to: Date };

/** Fenêtre visible d’un calendrier, bornée à 400 jours. */
export function parseRange(query: unknown): DateRange | undefined {
  const day = z.string().max(40).transform((v) => new Date(v)).pipe(z.date());
  const { from, to } = z.object({ from: day.optional(), to: day.optional() }).parse(query ?? {});
  if (!from && !to) return undefined;
  return z
    .object({ from: z.date(), to: z.date() })
    .refine((v) => v.to > v.from && v.to.getTime() - v.from.getTime() <= 400 * 86_400_000)
    .parse({ from, to });
}
