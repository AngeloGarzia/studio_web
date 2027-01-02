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

/** Centres approximatifs des communes : seule position affichée publiquement. */
const COMMUNE_CENTERS: Record<(typeof L2_COMMUNES)[number], [number, number]> = {
  "Balaruc-les-Bains": [43.441, 3.677],
  "Balaruc-le-Vieux": [43.46, 3.685],
  "Sète": [43.403, 3.697],
  Frontignan: [43.447, 3.756],
  "Vic-la-Gardiole": [43.49, 3.797],
  Mireval: [43.508, 3.802],
  Gigean: [43.5, 3.712],
  Poussan: [43.489, 3.67],
  Loupian: [43.45, 3.614],
  Bouzigues: [43.449, 3.658],
  "Mèze": [43.427, 3.605],
  Marseillan: [43.356, 3.528]
};

const communeKey = (value: string) =>
  value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

export function communeZone(city: string | null | undefined): { name: string; center: [number, number] } | null {
  if (!city?.trim()) return null;
  const name = L2_COMMUNES.find((c) => communeKey(c) === communeKey(city));
  return name ? { name, center: COMMUNE_CENTERS[name] } : null;
}
