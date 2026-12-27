export type AppRole = "ADMIN" | "OWNER" | "CLIENT";

/** Admin ou propriétaire : gestion du logement. */
export function isManagerRole(role: string | null | undefined): boolean {
  return role === "ADMIN" || role === "OWNER";
}

/** Administrateur uniquement. */
export function isAdminRole(role: string | null | undefined): boolean {
  return role === "ADMIN";
}
