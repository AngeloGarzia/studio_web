/** Politique appliquée au build de production. Le stockage S3 des dépôts directs est couvert par https:. */
export function buildCsp(apiUrl: string | undefined, storageOrigin?: string): string {
  const api = apiUrl?.trim() ? new URL(apiUrl.trim()).origin : "";
  const ws = api ? api.replace(/^http/, "ws") : "";
  const storage = storageOrigin?.trim() ? new URL(storageOrigin.trim()).origin : "https:";
  const join = (...v: string[]) => v.filter(Boolean).join(" ");
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    join("img-src 'self' data: blob: https://*.tile.openstreetmap.org", api),
    join("media-src 'self' blob:", api),
    "font-src 'self' data:",
    join("connect-src 'self' https://nominatim.openstreetmap.org", api, ws, storage),
    "frame-src 'self' blob: https://www.openstreetmap.org",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'"
  ].join("; ");
}
