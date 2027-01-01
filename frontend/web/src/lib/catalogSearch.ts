import { t } from "./i18n";

export type CatalogStayKind = "" | "CURE" | "VACATION";
export type CatalogTravelers = "" | "1" | "2" | "3" | "4";

export type CatalogSearchCriteria = {
  place: string;
  arrival: string;
  departure: string;
  stayKind: CatalogStayKind;
  travelers: CatalogTravelers;
  pmr: boolean;
};

const STORAGE_KEY = "sdg_catalog_search";

export function emptyCatalogSearch(): CatalogSearchCriteria {
  return { place: "", arrival: "", departure: "", stayKind: "", travelers: "", pmr: false };
}

function asStayKind(value: unknown): CatalogStayKind {
  return value === "CURE" || value === "VACATION" ? value : "";
}

function asTravelers(value: unknown): CatalogTravelers {
  return value === "1" || value === "2" || value === "3" || value === "4" ? value : "";
}

function asPlace(value: unknown): string {
  return typeof value === "string" ? value.trim().slice(0, 80) : "";
}

function asYmd(value: unknown): string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

function normalizeCriteria(parsed: Partial<CatalogSearchCriteria>): CatalogSearchCriteria {
  return {
    place: asPlace(parsed.place),
    arrival: asYmd(parsed.arrival),
    departure: asYmd(parsed.departure),
    stayKind: asStayKind(parsed.stayKind),
    travelers: asTravelers(parsed.travelers),
    pmr: parsed.pmr === true
  };
}

export function readCatalogSearch(): CatalogSearchCriteria {
  if (typeof sessionStorage === "undefined") return emptyCatalogSearch();
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyCatalogSearch();
    return normalizeCriteria(JSON.parse(raw) as Partial<CatalogSearchCriteria>);
  } catch {
    return emptyCatalogSearch();
  }
}

export function saveCatalogSearch(criteria: CatalogSearchCriteria): void {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(criteria));
}

export function catalogSearchFromParams(params: URLSearchParams): CatalogSearchCriteria {
  return normalizeCriteria({
    place: params.get("place") ?? "",
    arrival: params.get("arrival") ?? "",
    departure: params.get("departure") ?? "",
    stayKind: (params.get("stayKind") ?? "") as CatalogStayKind,
    travelers: (params.get("travelers") ?? "") as CatalogTravelers,
    pmr: params.get("pmr") === "1"
  });
}

export function catalogSearchToParams(criteria: CatalogSearchCriteria): URLSearchParams {
  const params = new URLSearchParams();
  if (criteria.place) params.set("place", criteria.place);
  if (criteria.arrival) params.set("arrival", criteria.arrival);
  if (criteria.departure) params.set("departure", criteria.departure);
  if (criteria.stayKind) params.set("stayKind", criteria.stayKind);
  if (criteria.travelers) params.set("travelers", criteria.travelers);
  if (criteria.pmr) params.set("pmr", "1");
  return params;
}

export function catalogSearchQuery(criteria: CatalogSearchCriteria): string {
  const params = catalogSearchToParams(criteria);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function hasCatalogSearch(criteria: CatalogSearchCriteria): boolean {
  return Boolean(criteria.place || criteria.arrival || criteria.departure || criteria.stayKind || criteria.travelers || criteria.pmr);
}

export function readCatalogSearchPreferringUrl(params: URLSearchParams): CatalogSearchCriteria {
  const fromUrl = catalogSearchFromParams(params);
  if (hasCatalogSearch(fromUrl)) return fromUrl;
  return readCatalogSearch();
}

export function catalogSearchError(criteria: CatalogSearchCriteria, todayYmd: string, locale: "fr" | "en" = "fr"): string | null {
  if (criteria.arrival && criteria.arrival < todayYmd) return t("search.pastArrival", locale);
  if (!criteria.arrival && criteria.departure) return t("search.needArrival", locale);
  if (criteria.arrival && !criteria.departure) return t("search.needDeparture", locale);
  if (criteria.arrival && criteria.departure && !(criteria.departure > criteria.arrival)) {
    return t("search.departureAfter", locale);
  }
  return null;
}

export function catalogSearchSummary(criteria: CatalogSearchCriteria, locale: "fr" | "en" = "fr"): string | null {
  const parts: string[] = [];
  if (criteria.arrival && criteria.departure) {
    parts.push(t("search.fromTo", locale, { from: formatFr(criteria.arrival), to: formatFr(criteria.departure) }));
  } else if (criteria.arrival) parts.push(t("search.from", locale, { from: formatFr(criteria.arrival) }));
  if (criteria.place) parts.push(criteria.place);
  if (criteria.stayKind === "CURE") parts.push(t("search.cureShort", locale));
  if (criteria.stayKind === "VACATION") parts.push(t("search.vacationShort", locale));
  if (criteria.travelers === "1") parts.push(t("search.travelerOne", locale));
  if (criteria.travelers && criteria.travelers !== "1") parts.push(t("search.travelersN", locale, { count: criteria.travelers }));
  if (criteria.pmr) parts.push(t("search.pmrShort", locale));
  if (parts.length === 0) return null;
  const stayNote =
    criteria.stayKind === "CURE" || criteria.stayKind === "VACATION" ? t("search.stayNote", locale) : "";
  return `${t("search.summary", locale, { parts: parts.join(" · ") })}${stayNote}`;
}

function formatFr(ymd: string): string {
  const [year, month, day] = ymd.split("-");
  return `${day}/${month}/${year}`;
}
