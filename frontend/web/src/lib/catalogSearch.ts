export type CatalogStayKind = "" | "CURE" | "VACATION";
export type CatalogThermes = "" | "NEAR";

export type CatalogSearchCriteria = {
  arrival: string;
  departure: string;
  stayKind: CatalogStayKind;
  thermes: CatalogThermes;
};

const STORAGE_KEY = "sdg_catalog_search";

export function emptyCatalogSearch(): CatalogSearchCriteria {
  return { arrival: "", departure: "", stayKind: "", thermes: "" };
}

function asStayKind(value: unknown): CatalogStayKind {
  return value === "CURE" || value === "VACATION" ? value : "";
}

function asThermes(value: unknown): CatalogThermes {
  return value === "NEAR" ? value : "";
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
      arrival: asYmd(parsed.arrival),
      departure: asYmd(parsed.departure),
      stayKind: asStayKind(parsed.stayKind),
      thermes: asThermes(parsed.thermes)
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
  if (criteria.stayKind === "CURE") parts.push("cure (3 semaines)");
  if (criteria.stayKind === "VACATION") parts.push("vacances");
  if (criteria.thermes === "NEAR") parts.push("proche des thermes");
  if (parts.length === 0) return null;
  return `Recherche enregistrée : ${parts.join(" · ")}. Les logements libres selon ces dates s’ouvrent ensuite depuis une carte.`;
}

function formatFr(ymd: string): string {
  const [year, month, day] = ymd.split("-");
  return `${day}/${month}/${year}`;
}
