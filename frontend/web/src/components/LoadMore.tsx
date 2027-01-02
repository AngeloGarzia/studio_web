import React from "react";
import { PAGE_SIZE } from "../lib/api";

/** Nombre de pages demandées par l’utilisateur ; un rechargement garde ce qui est déjà affiché. */
export function usePages() {
  const pages = React.useRef(1);
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const more = async (reload: () => Promise<unknown>) => {
    setBusy(true);
    setFailed(false);
    pages.current += 1;
    try {
      await reload();
    } catch {
      pages.current -= 1;
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const hasMore = (...counts: number[]) => counts.some((n) => n >= pages.current * PAGE_SIZE);
  return { pages, busy, failed, more, hasMore };
}

/** Valeur stabilisée après la frappe, pour interroger le serveur. */
export function useDebounced(value: string, ms = 250) {
  const [settled, setSettled] = React.useState(value);
  React.useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export function LoadMore({
  pager,
  counts,
  reload,
  label = "Afficher plus",
  errorLabel = "La suite n’a pas pu être chargée. Réessayez."
}: {
  pager: ReturnType<typeof usePages>;
  counts: number[];
  reload: () => Promise<unknown>;
  label?: string;
  errorLabel?: string;
}) {
  if (!pager.hasMore(...counts)) return null;
  return (
    <div className="mt-3">
      <button type="button" className="sdg-btn-soft" disabled={pager.busy} onClick={() => void pager.more(reload)}>
        {label}
      </button>
      {pager.failed ? <p role="alert" className="mt-2 text-sm font-semibold text-rose-700">{errorLabel}</p> : null}
    </div>
  );
}
