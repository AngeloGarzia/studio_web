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
