export type CatalogStayKind = "" | "CURE" | "VACATION";
export type CatalogThermes = "" | "NEAR";
export type CatalogTravelers = "" | "1" | "2" | "3" | "4";

export type CatalogSearchCriteria = {
  place: string;
  arrival: string;
  departure: string;
  stayKind: CatalogStayKind;
  thermes: CatalogThermes;
  travelers: CatalogTravelers;
};

const STORAGE_KEY = "sdg_catalog_search";

export function emptyCatalogSearch(): CatalogSearchCriteria {
  return { place: "", arrival: "", departure: "", stayKind: "", thermes: "", travelers: "" };
}

function asStayKind(value: unknown): CatalogStayKind {
  return value === "CURE" || value === "VACATION" ? value : "";
}

function asThermes(value: unknown): CatalogThermes {
  return value === "NEAR" ? value : "";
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

export function readCatalogSearch(): CatalogSearchCriteria {
  if (typeof sessionStorage === "undefined") return emptyCatalogSearch();
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyCatalogSearch();
    const parsed = JSON.parse(raw) as Partial<CatalogSearchCriteria>;
    return {
      place: asPlace(parsed.place),
      arrival: asYmd(parsed.arrival),
      departure: asYmd(parsed.departure),
      stayKind: asStayKind(parsed.stayKind),
      thermes: asThermes(parsed.thermes),
      travelers: asTravelers(parsed.travelers)
    };
  } catch {
    return emptyCatalogSearch();
  }
}

export function saveCatalogSearch(criteria: CatalogSearchCriteria): void {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(criteria));
}

export function catalogSearchError(criteria: CatalogSearchCriteria, todayYmd: string): string | null {
  if (criteria.arrival && criteria.arrival < todayYmd) return "La date d’arrivée ne peut pas être dans le passé.";
  if (!criteria.arrival && criteria.departure) return "Indique une date d’arrivée.";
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
  if (criteria.thermes === "NEAR") parts.push("proche des thermes");
  if (criteria.travelers === "1") parts.push("1 voyageur");
  if (criteria.travelers && criteria.travelers !== "1") parts.push(`${criteria.travelers} voyageurs`);
  if (parts.length === 0) return null;
  return `Recherche enregistrée : ${parts.join(" · ")}. Les logements libres selon ces dates s’ouvrent ensuite depuis une carte.`;
}

function formatFr(ymd: string): string {
  const [year, month, day] = ymd.split("-");
  return `${day}/${month}/${year}`;
}
