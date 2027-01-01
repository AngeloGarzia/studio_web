export const APP_ROLES = ["ADMIN", "MANAGER", "OWNER", "CLIENT"] as const;
export type AppRole = (typeof APP_ROLES)[number];

/** Admin, gestionnaire ou propriétaire : accès à la gestion du logement. */
export function isManagerRole(role: string | null | undefined): boolean {
  return role === "ADMIN" || role === "MANAGER" || role === "OWNER";
}

/** Administrateur uniquement. */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === "ADMIN";
}

/** Gestion mensuelle (M1) : propriétaire ou admin. */
export function isMonthlyBackofficeRole(role: string | null | undefined): boolean {
  return role === "ADMIN" || role === "OWNER";
}
