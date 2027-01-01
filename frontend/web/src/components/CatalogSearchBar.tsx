import React from "react";
import {
  catalogSearchError,
  type CatalogSearchCriteria,
  type CatalogStayKind,
  type CatalogTravelers
} from "../lib/catalogSearch";
import { useLocale } from "../lib/locale";

function todayYmd(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function placeKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+et environs$/, "")
    .trim();
}

export function CatalogSearchBar({
  cities,
  initial,
  onSearch
}: {
  cities: string[];
  initial: CatalogSearchCriteria;
  onSearch: (criteria: CatalogSearchCriteria) => void;
}) {
  const { locale, t } = useLocale();
  const [draft, setDraft] = React.useState<CatalogSearchCriteria>(initial);
  const [error, setError] = React.useState<string | null>(null);
  const today = todayYmd();
  const places = React.useMemo(() => {
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const city of cities.map((value) => value.trim()).filter(Boolean)) {
      const key = placeKey(city);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      unique.push(city.replace(/\s+et environs$/i, "").trim() || city);
    }
    return unique;
  }, [cities]);

  React.useEffect(() => {
    setDraft(initial);
  }, [initial]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const nextError = catalogSearchError(draft, today, locale);
    if (nextError) {
      setError(nextError);
      return;
    }
    setError(null);
    onSearch(draft);
  };

  return (
    <form className="sdg-catalog-search" onSubmit={submit}>
      <label className="sdg-catalog-search__field">
        <span>{t("search.place")}</span>
        <select
          className="sdg-input"
          value={draft.place}
          onChange={(event) => setDraft({ ...draft, place: event.target.value })}
        >
          <option value="">{t("search.allPlaces")}</option>
          {places.map((place) => (
            <option key={place} value={place}>
              {place}
            </option>
          ))}
        </select>
      </label>
      <label className="sdg-catalog-search__field">
        <span>{t("search.arrival")}</span>
        <input
          className="sdg-input"
          type="date"
          min={today}
          value={draft.arrival}
          onChange={(event) => setDraft({ ...draft, arrival: event.target.value })}
        />
      </label>
      <label className="sdg-catalog-search__field">
        <span>{t("search.departure")}</span>
        <input
          className="sdg-input"
          type="date"
          min={draft.arrival || today}
          value={draft.departure}
          onChange={(event) => setDraft({ ...draft, departure: event.target.value })}
        />
      </label>
      <label className="sdg-catalog-search__field">
        <span>{t("search.stayKind")}</span>
        <select
          className="sdg-input"
          value={draft.stayKind}
          onChange={(event) => setDraft({ ...draft, stayKind: event.target.value as CatalogStayKind })}
        >
          <option value="">{t("search.all")}</option>
          <option value="CURE">{t("search.cure")}</option>
          <option value="VACATION">{t("search.vacation")}</option>
        </select>
      </label>
      <label className="sdg-catalog-search__field">
        <span>{t("search.travelers")}</span>
        <select
          className="sdg-input"
          value={draft.travelers}
          onChange={(event) => setDraft({ ...draft, travelers: event.target.value as CatalogTravelers })}
        >
          <option value="">{t("search.all")}</option>
          <option value="1">{t("search.travelerOne")}</option>
          <option value="2">{t("search.travelersN", { count: 2 })}</option>
          <option value="3">{t("search.travelersN", { count: 3 })}</option>
          <option value="4">{t("search.travelersN", { count: 4 })}</option>
        </select>
      </label>
      <label className="sdg-catalog-search__field">
        <span>{t("search.access")}</span>
        <select
          className="sdg-input"
          value={draft.pmr ? "1" : ""}
          onChange={(event) => setDraft({ ...draft, pmr: event.target.value === "1" })}
        >
          <option value="">{t("search.allLodgings")}</option>
          <option value="1">{t("search.pmr")}</option>
        </select>
      </label>
      <button type="submit" className="sdg-btn-primary sdg-catalog-search__btn">
        {t("search.submit")}
      </button>
      {error ? <p className="sdg-catalog-search__error">{error}</p> : null}
    </form>
  );
}
