/** Masquage des données personnelles avant émission vers un gestionnaire (D2/M1). */
export function redactPersonalText(text: string): string {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[coordonnées masquées]")
    .replace(/(?:\+33|0033|0)\s*[1-9](?:[\s.-]*\d{2}){4}/g, "[coordonnées masquées]")
    .replace(/^(Prénom|Nom|Email|Téléphone|Résidence principale)\s*:.*$/gim, "$1 : [masqué]");
}

export function redactMessageForManager<T extends { body?: unknown; sender?: unknown }>(message: T): T {
  const copy: Record<string, unknown> = { ...(message as Record<string, unknown>) };
  if (typeof copy.body === "string") copy.body = redactPersonalText(copy.body);
  if (copy.sender && typeof copy.sender === "object") {
    copy.sender = { ...(copy.sender as Record<string, unknown>), email: "", profileName: "" };
  }
  return copy as T;
}
