export type CatalogStayKind = "" | "CURE" | "VACATION";
export type CatalogTravelers = "" | "1" | "2" | "3" | "4";

export type CatalogSearchCriteria = {
  place: string;
  arrival: string;
  departure: string;
  stayKind: CatalogStayKind;
  travelers: CatalogTravelers;
};

const STORAGE_KEY = "sdg_catalog_search";

export function emptyCatalogSearch(): CatalogSearchCriteria {
  return { place: "", arrival: "", departure: "", stayKind: "", travelers: "" };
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
    travelers: asTravelers(parsed.travelers)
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
    travelers: (params.get("travelers") ?? "") as CatalogTravelers
  });
}

export function catalogSearchToParams(criteria: CatalogSearchCriteria): URLSearchParams {
  const params = new URLSearchParams();
  if (criteria.place) params.set("place", criteria.place);
  if (criteria.arrival) params.set("arrival", criteria.arrival);
  if (criteria.departure) params.set("departure", criteria.departure);
  if (criteria.stayKind) params.set("stayKind", criteria.stayKind);
  if (criteria.travelers) params.set("travelers", criteria.travelers);
  return params;
}

export function catalogSearchQuery(criteria: CatalogSearchCriteria): string {
  const params = catalogSearchToParams(criteria);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function hasCatalogSearch(criteria: CatalogSearchCriteria): boolean {
  return Boolean(criteria.place || criteria.arrival || criteria.departure || criteria.stayKind || criteria.travelers);
}

export function readCatalogSearchPreferringUrl(params: URLSearchParams): CatalogSearchCriteria {
  const fromUrl = catalogSearchFromParams(params);
  if (hasCatalogSearch(fromUrl)) return fromUrl;
  return readCatalogSearch();
}

export function catalogSearchError(criteria: CatalogSearchCriteria, todayYmd: string): string | null {
  if (criteria.arrival && criteria.arrival < todayYmd) return "La date d’arrivée ne peut pas être dans le passé.";
  if (!criteria.arrival && criteria.departure) return "Indique une date d’arrivée.";
  if (criteria.arrival && !criteria.departure) return "Indique une date de départ.";
  if (criteria.arrival && criteria.departure && !(criteria.departure > criteria.arrival)) {
    return "La date de départ doit être après la date d’arrivée.";
  }
  return null;
}

export function catalogSearchSummary(criteria: CatalogSearchCriteria): string | null {
  const parts: string[] = [];
  if (criteria.arrival && criteria.departure) parts.push(`du ${formatFr(criteria.arrival)} au ${formatFr(criteria.departure)}`);
  else if (criteria.arrival) parts.push(`à partir du ${formatFr(criteria.arrival)}`);
  if (criteria.place) parts.push(criteria.place);
  if (criteria.stayKind === "CURE") parts.push("cure (3 semaines)");
  if (criteria.stayKind === "VACATION") parts.push("vacances");
  if (criteria.travelers === "1") parts.push("1 voyageur");
  if (criteria.travelers && criteria.travelers !== "1") parts.push(`${criteria.travelers} voyageurs`);
  if (parts.length === 0) return null;
  const stayNote =
    criteria.stayKind === "CURE" || criteria.stayKind === "VACATION"
      ? " Le type de séjour est noté, sans filtrer le catalogue."
      : "";
  return `Recherche : ${parts.join(" · ")}.${stayNote}`;
}

function formatFr(ymd: string): string {
  const [year, month, day] = ymd.split("-");
  return `${day}/${month}/${year}`;
}
