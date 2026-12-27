import React from "react";
import {
  catalogSearchError,
  readCatalogSearch,
  saveCatalogSearch,
  type CatalogSearchCriteria,
  type CatalogStayKind,
  type CatalogThermes
} from "../lib/catalogSearch";

function todayYmd(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function CatalogSearchBar({ onSearch }: { onSearch: (criteria: CatalogSearchCriteria) => void }) {
  const [draft, setDraft] = React.useState<CatalogSearchCriteria>(() => readCatalogSearch());
  const [error, setError] = React.useState<string | null>(null);
  const today = todayYmd();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextError = catalogSearchError(draft, today);
    if (nextError) {
      setError(nextError);
      return;
    }
    setError(null);
    saveCatalogSearch(draft);
    onSearch(draft);
  };

  return (
    <form className="sdg-catalog-search" onSubmit={submit}>
      <label className="sdg-catalog-search__field">
        <span>Arrivée</span>
        <input
          className="sdg-input"
          type="date"
          min={today}
          value={draft.arrival}
          onChange={(event) => setDraft({ ...draft, arrival: event.target.value })}
        />
      </label>
      <label className="sdg-catalog-search__field">
        <span>Départ</span>
        <input
          className="sdg-input"
          type="date"
          min={draft.arrival || today}
          value={draft.departure}
          onChange={(event) => setDraft({ ...draft, departure: event.target.value })}
        />
      </label>
      <label className="sdg-catalog-search__field">
        <span>Type de séjour</span>
        <select
          className="sdg-input"
          value={draft.stayKind}
          onChange={(event) => setDraft({ ...draft, stayKind: event.target.value as CatalogStayKind })}
        >
          <option value="">Tous</option>
          <option value="CURE">Cure (3 semaines)</option>
          <option value="VACATION">Vacances</option>
        </select>
      </label>
      <label className="sdg-catalog-search__field">
        <span>Proximité des thermes</span>
        <select
          className="sdg-input"
          value={draft.thermes}
          onChange={(event) => setDraft({ ...draft, thermes: event.target.value as CatalogThermes })}
        >
          <option value="">Tous</option>
          <option value="NEAR">Proche des thermes</option>
        </select>
      </label>
      <button type="submit" className="sdg-btn-primary sdg-catalog-search__btn">
        Rechercher
      </button>
      {error ? <p className="sdg-catalog-search__error">{error}</p> : null}
    </form>
  );
}
