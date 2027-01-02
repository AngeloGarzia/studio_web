const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** Flèches : jour voisin. Entrée / Espace : choix. Renvoie true si la touche active le jour. */
export function handleDayKey(e: { key: string; preventDefault(): void }, el: HTMLElement): boolean {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    return true;
  }
  const step = STEPS[e.key];
  const ymd = el.dataset.calDay;
  if (!step || !ymd) return false;
  e.preventDefault();
  const next = new Date(Date.parse(`${ymd}T00:00:00Z`) + step * 86_400_000).toISOString().slice(0, 10);
  (el.closest(".fc") ?? document).querySelector<HTMLElement>(`[data-cal-day="${next}"]`)?.focus();
  return false;
}
