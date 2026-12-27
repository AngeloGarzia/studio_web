/** Date du jour à Paris, au format YYYY-MM-DD. */
export function parisTodayYmd(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
}

export function utcYmd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function nightCount(start: Date, end: Date): number {
  return Math.round((end.getTime() - start.getTime()) / 86_400_000);
}
