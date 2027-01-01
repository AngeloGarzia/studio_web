/** Liste L2 validée le 1er janvier 2027. */
export const L2_COMMUNES = [
  "Balaruc-les-Bains",
  "Balaruc-le-Vieux",
  "Sète",
  "Frontignan",
  "Vic-la-Gardiole",
  "Mireval",
  "Gigean",
  "Poussan",
  "Loupian",
  "Bouzigues",
  "Mèze",
  "Marseillan"
] as const;

export type L2Commune = (typeof L2_COMMUNES)[number];

export function normalizeCommune(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const BY_NORMALIZED = new Map(L2_COMMUNES.map((name) => [normalizeCommune(name), name]));

export function resolveL2Commune(value: string | null | undefined): L2Commune | null {
  if (!value?.trim()) return null;
  return (BY_NORMALIZED.get(normalizeCommune(value)) as L2Commune | undefined) ?? null;
}

export const CITY_OUT_OF_SCOPE_MESSAGE =
  "Ce logement est hors du périmètre autorisé. Choisissez une commune de la liste : " +
  L2_COMMUNES.join(", ") +
  ".";

export function assertL2Commune(value: string | null | undefined): L2Commune {
  const resolved = resolveL2Commune(value);
  if (!resolved) {
    throw Object.assign(new Error("CITY_OUT_OF_SCOPE"), { code: "CITY_OUT_OF_SCOPE" });
  }
  return resolved;
}
