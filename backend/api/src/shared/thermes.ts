/**
 * Thermes de Balaruc-les-Bains, 1 rue du Mont Saint-Clair, 34540 Balaruc-les-Bains
 * (adresse officielle, eaux-thermales-balaruc.com). Coordonnées du bâtiment
 * thermal : 43.43664, 3.67584. Sert uniquement à calculer une distance
 * indicative affichée au public ; les coordonnées du logement ne sortent jamais.
 */
export const THERMES_BALARUC = { latitude: 43.43664, longitude: 3.67584 } as const;

export function distanceThermesKm(latitude: number | null | undefined, longitude: number | null | undefined): number | null {
  if (latitude == null || longitude == null || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(latitude - THERMES_BALARUC.latitude);
  const dLon = rad(longitude - THERMES_BALARUC.longitude);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(THERMES_BALARUC.latitude)) * Math.cos(rad(latitude)) * Math.sin(dLon / 2) ** 2;
  const km = 6371 * 2 * Math.asin(Math.sqrt(a));
  return Math.round(km * 10) / 10;
}
