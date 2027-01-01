export type UiLocale = "fr" | "en";

export function parseUiLocale(value: unknown): UiLocale {
  if (typeof value === "string" && value.trim().toLowerCase().startsWith("en")) return "en";
  return "fr";
}

export function localeFromRequest(req: { headers: Record<string, unknown>; body?: unknown }): UiLocale {
  const header = req.headers["x-locale"];
  if (typeof header === "string" && header.trim()) return parseUiLocale(header);
  if (req.body && typeof req.body === "object" && "locale" in req.body) {
    return parseUiLocale((req.body as { locale?: unknown }).locale);
  }
  return "fr";
}
