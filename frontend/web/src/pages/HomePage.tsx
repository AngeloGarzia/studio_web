import React from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import interactionPlugin, { DateClickArg } from "@fullcalendar/interaction";
import multiMonthPlugin from "@fullcalendar/multimonth";

import { CatalogSearchBar } from "../components/CatalogSearchBar";
import { EstablishmentsMap } from "../components/EstablishmentsMap";
import { PeekCarousel } from "../components/PeekCarousel";
import { RingCarousel } from "../components/RingCarousel";
import { api, mediaUrl, readApiError, type PublicSettings } from "../lib/api";
import { useAuth } from "../lib/auth";
import {
  catalogSearchQuery,
  catalogSearchSummary,
  hasCatalogSearch,
  readCatalogSearchPreferringUrl,
  saveCatalogSearch,
  type CatalogSearchCriteria
} from "../lib/catalogSearch";
import { lodgingCanonical, resetPageMeta, setPageMeta } from "../lib/pageMeta";
import { isManagerRole } from "../lib/roles";

type CalendarData = {
  /** Plages occupées opaques (pas d’id / statut côté API publique). */
  bookings: Array<{ startDate: string; endDate: string }>;
  blocks: Array<{ startDate: string; endDate: string }>;
  dayConfigs?: Array<{
    date: string;
    priceCents: number;
    promoPercent?: number | null;
    promoLabel?: string | null;
    arrivalAllowed?: boolean | null;
    departureAllowed?: boolean | null;
  }>;
};

function dayConfigSortKey(d: { date: string }): string {
  return d.date.slice(0, 10);
}

function rangeKey(r: { startDate: string; endDate: string }): string {
  return `${r.startDate}|${r.endDate}`;
}

/** Fusionne les chargements calendrier (navigation mois / plages étendues) sans perdre les tuiles déjà connues. */
function mergeCalendarData(prev: CalendarData | null, incoming: CalendarData): CalendarData {
  if (!prev) return incoming;
  const dcMap = new Map<string, NonNullable<CalendarData["dayConfigs"]>[number]>();
  for (const d of prev.dayConfigs ?? []) {
    dcMap.set(dayConfigSortKey(d), d);
  }
  for (const d of incoming.dayConfigs ?? []) {
    dcMap.set(dayConfigSortKey(d), d);
  }
  const bookingByKey = new Map((prev.bookings ?? []).map((b) => [rangeKey(b), b]));
  for (const b of incoming.bookings ?? []) {
    bookingByKey.set(rangeKey(b), b);
  }
  const blockByKey = new Map((prev.blocks ?? []).map((b) => [rangeKey(b), b]));
  for (const b of incoming.blocks ?? []) {
    blockByKey.set(rangeKey(b), b);
  }
  return {
    bookings: Array.from(bookingByKey.values()),
    blocks: Array.from(blockByKey.values()),
    dayConfigs: Array.from(dcMap.values())
  };
}
type PortfolioItem = { id: string; title?: string | null; type: "image" | "video" | string; url?: string | null; publicUrl?: string | null };

type PublicStayPromo = {
  id: string;
  validFrom: string;
  validToInclusive: string;
  minStayNights: number;
  promoPercent: number;
  label?: string | null;
};

function NoEntryIcon({ title, className }: { title: string; className: string }) {
  return (
    <svg
      aria-label={title}
      role="img"
      viewBox="0 0 24 24"
      className={`h-3.5 w-3.5 shrink-0 md:h-4 md:w-4 ${className}`}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <title>{title}</title>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" />
      <path d="M7.5 16.5L16.5 7.5" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

/** Date affichée sur la cellule agenda (fuseau navigateur — évite décalage +1 jour vs UTC sur .toISOString()). */
function localDayKey(d: Date) {
  const x = new Date(d);
  const yyyy = x.getFullYear();
  const mm = String(x.getMonth() + 1).padStart(2, "0");
  const dd = String(x.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Jour civil de la case FullCalendar (priorité à dateStr).
 * Ne jamais utiliser `toISOString().slice(0,10)` sur `arg.date` pour une case : à Paris en été,
 * le 02/06 minuit local = 01/06 en UTC → on affichait par erreur les règles du 01/06 sur la case du 02/06.
 */
function fcCellYmd(arg: { date: Date; dateStr?: string }): string {
  const s = arg.dateStr?.trim();
  if (s && s.length >= 10) return s.slice(0, 10);
  return localDayKey(arg.date);
}

/** +1 jour calendrier local (même logique que l’admin pour les plages bloquées). */
function addDaysLocal(d: Date, days: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + days);
  return x;
}

/** +N jours en calendrier local (cohérent avec dateStr FullCalendar). */
function addWallDaysYmd(ymd: string, deltaDays: number): string {
  const [ys, ms, ds] = ymd.slice(0, 10).split("-");
  const t = new Date(Number(ys), Number(ms) - 1, Number(ds) + deltaDays);
  return localDayKey(t);
}

function dbNightYmd(d: Date | string) {
  return new Date(d).toISOString().slice(0, 10);
}

/** Libellés Arrivée / Départ : aligné sur le jour civil de la case (dateStr FC), cohérent avec les clics. */
function cellMatchesLabelYmd(arg: { date: Date; dateStr?: string }, ymd: string | null): boolean {
  if (!ymd || ymd.length < 10) return false;
  return fcCellYmd(arg) === ymd.slice(0, 10);
}

/** Nuits calendaires [startStr, endStr) — endStr exclus (convention FullCalendar). */
function eachNightBetween(startStr: string, endExclusiveStr: string): string[] {
  const from = startStr.slice(0, 10);
  const endEx = endExclusiveStr.slice(0, 10);
  const nights: string[] = [];
  for (let cur = from; cur < endEx; cur = addWallDaysYmd(cur, 1)) {
    nights.push(cur);
    if (nights.length > 3700) break;
  }
  return nights;
}

/** Toutes les nuits entre deux jours inclus (double-clic desktop). */
function eachNightInclusive(aYmd: string, bYmd: string): string[] {
  const sorted = [aYmd.slice(0, 10), bYmd.slice(0, 10)].sort();
  const lo = sorted[0]!;
  const hi = sorted[1]!;
  const nights: string[] = [];
  for (let cur = lo; ; cur = addWallDaysYmd(cur, 1)) {
    nights.push(cur);
    if (cur === hi) break;
    if (nights.length > 3700) break;
  }
  return nights;
}

/** JJ/MM/AAAA (UTC), cohérent avec les nuits stockées à minuit UTC. */
function formatDdMmYyyyUtc(isoDateStr: string): string {
  const ymd = isoDateStr.slice(0, 10);
  const d = new Date(`${ymd}T12:00:00.000Z`);
  if (!Number.isFinite(d.getTime())) return ymd;
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
}

/** Affiche des centimes comme euros entiers (arrondi comme ailleurs sur le site). */
function centsAsEuroIntegerStr(cents: number): string {
  return (Math.round(cents) / 100).toFixed(0);
}

function catalogFacts(surfaceM2: number | null | undefined, equipments: string[] | undefined): string {
  const parts = [
    surfaceM2 != null ? `${surfaceM2} m²` : null,
    ...(equipments ?? []).slice(0, 3)
  ].filter((part): part is string => Boolean(part));
  return parts.join(" · ");
}

function catalogPriceLabel(priceFrom: { amountCents: number; period: "WEEK" | "MONTH" } | null | undefined): string {
  if (!priceFrom) return "Tarif sur demande";
  const euros = centsAsEuroIntegerStr(priceFrom.amountCents);
  if (priceFrom.period === "WEEK") return `dès ${euros} € / semaine`;
  return `${euros} € / mois`;
}

function bookingRequestError(code: unknown): string {
  if (code === "ACCOUNT_EXISTS_LOGIN_REQUIRED") {
    return "Un compte existe déjà avec cet email. Connecte-toi pour réserver, ou utilise une autre adresse.";
  }
  if (code === "RATE_LIMITED") return "Trop de demandes. Réessaie dans quelques minutes.";
  if (code === "DATES_UNAVAILABLE") return "Ces dates ne sont plus disponibles.";
  if (code === "PAST_DATES") return "Les dates passées ne peuvent pas être demandées.";
  if (code === "MIN_NIGHTS") return "Ce séjour est plus court que la durée minimale du logement.";
  if (code === "MAINTENANCE_MODE") return "Les réservations sont temporairement suspendues.";
  if (code === "ARRIVAL_NOT_ALLOWED") return "L’arrivée n’est pas autorisée ce jour.";
  if (code === "DEPARTURE_NOT_ALLOWED") return "Le départ n’est pas autorisé ce jour.";
  if (typeof code === "string" && code.trim()) return code;
  return "La demande n’a pas pu être envoyée.";
}

export function HomePage() {
  const { state, refresh } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const isManager = state.status === "authed" && isManagerRole(state.me.role);

  const greetFirstName =
    state.status === "authed"
      ? (() => {
          const p = state.me.profileName?.trim();
          if (p) {
            const first = p.split(/\s+/)[0] ?? "";
            if (first) return first.charAt(0).toLocaleUpperCase("fr-FR") + first.slice(1).toLocaleLowerCase("fr-FR");
          }
          const local = state.me.email.split("@")[0] ?? "";
          if (local) return local.charAt(0).toLocaleUpperCase("fr-FR") + local.slice(1).toLocaleLowerCase("fr-FR");
          return "toi";
        })()
      : null;

  const [wide, setWide] = React.useState<boolean>(() => (typeof window !== "undefined" ? window.matchMedia("(min-width: 768px)").matches : false));
  const [bookingOpen, setBookingOpen] = React.useState(false);
  const calRef = React.useRef<FullCalendar | null>(null);
  const demandeRef = React.useRef<HTMLDivElement>(null);
  const [settings, setSettings] = React.useState<PublicSettings | null>(null);
  const heroPoints = String(
    settings?.heroPoints ??
      "Réservations en direct propriétaire\nPrise de contact téléphonique\nContrat et bail envoyés par la poste\n100 % humain"
  )
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const [cal, setCal] = React.useState<CalendarData | null>(null);
  const [portfolio, setPortfolio] = React.useState<PortfolioItem[]>([]);
  const [stayPromos, setStayPromos] = React.useState<PublicStayPromo[]>([]);
  const [select, setSelect] = React.useState<{ start: string; end: string } | null>(null);
  const [notes, setNotes] = React.useState("");
  const [equipment, setEquipment] = React.useState("");
  const [guestName, setGuestName] = React.useState("");
  const [guestEmail, setGuestEmail] = React.useState("");
  const [guestPhone, setGuestPhone] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [ok, setOk] = React.useState<string | null>(null);
  const [pricingPreview, setPricingPreview] = React.useState<Awaited<ReturnType<typeof api.publicBookingPricingPreview>> | null>(null);
  const [pricingPreviewLoading, setPricingPreviewLoading] = React.useState(false);
  const [pricingPreviewError, setPricingPreviewError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  /** undefined : visite pas encore lue. null : accueil anonyme, choix du logement. */
  const [visitId, setVisitId] = React.useState<string | null | undefined>(undefined);
  const [catalog, setCatalog] = React.useState<
    Array<{
      id: string;
      slug: string;
      name: string;
      rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
      summary: string;
      city: string;
      address: string | null;
      latitude: number | null;
      longitude: number | null;
      surfaceM2?: number | null;
      maxGuests?: number;
      equipments?: string[];
      priceFrom?: { amountCents: number; period: "WEEK" | "MONTH" } | null;
      coverUrl: string | null;
      ringImages: string[];
    }>
  >([]);
  const [placeCities, setPlaceCities] = React.useState<string[]>([]);
  const [catalogError, setCatalogError] = React.useState<string | null>(null);
  const { slug } = useParams();
  const [searchParams] = useSearchParams();
  const [catalogSearch, setCatalogSearch] = React.useState<CatalogSearchCriteria>(() =>
    readCatalogSearchPreferringUrl(searchParams)
  );
  const [choosingId, setChoosingId] = React.useState<string | null>(null);
  const [lodgingMissing, setLodgingMissing] = React.useState(false);
  const [lodgingDescription, setLodgingDescription] = React.useState("");
  const lodgingReady = typeof visitId === "string";

  React.useEffect(() => {
    setCatalogSearch(readCatalogSearchPreferringUrl(searchParams));
  }, [searchParams]);

  React.useEffect(() => {
    if (slug) return;
    if ([...searchParams.keys()].length > 0) return;
    const stored = readCatalogSearchPreferringUrl(searchParams);
    if (!hasCatalogSearch(stored)) return;
    navigate(`/${catalogSearchQuery(stored)}`, { replace: true });
  }, [slug, searchParams, navigate]);

  React.useEffect(() => {
    if (state.status === "loading") return;
    if (!slug) {
      setLodgingMissing(false);
      setLodgingDescription("");
      setVisitId(null);
      resetPageMeta();
      return;
    }
    let cancelled = false;
    setVisitId(undefined);
    setLodgingMissing(false);
    setCal(null);
    setPortfolio([]);
    setSettings(null);
    setStayPromos([]);
    setSelect(null);
    void (async () => {
      try {
        const lodging = await api.publicEstablishmentBySlug(slug);
        if (cancelled) return;
        if (isManager) {
          try {
            await api.adminActivateEstablishment(lodging.id);
          } catch {
            // Un manager peut consulter un logement hors de son périmètre d’administration.
          }
        }
        await api.choosePublicEstablishment(lodging.id);
        if (cancelled) return;
        setLodgingDescription(lodging.description);
        setVisitId(lodging.id);
        const description = lodging.summary || lodging.description || `${lodging.name} à Balaruc-les-Bains`;
        const image = lodging.coverUrl?.startsWith("http")
          ? lodging.coverUrl
          : "https://www.balaruc.fr/hero-balaruc.jpg";
        setPageMeta({
          title: `${lodging.name} — balaruc.fr`,
          description,
          canonical: lodgingCanonical(lodging.slug),
          image
        });
      } catch {
        if (!cancelled) {
          setLodgingMissing(true);
          setVisitId(null);
          setPageMeta({
            title: "Logement introuvable — balaruc.fr",
            description: "Ce logement n’est pas disponible.",
            canonical: lodgingCanonical(slug)
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [state.status, slug, isManager]);

  React.useEffect(() => {
    const hash = location.hash.replace(/^#/, "");
    if (hash !== "comment-ca-marche" && hash !== "sdg-catalog" && hash !== "sdg-carte") return;
    if (visitId !== null) return;
    const node = document.getElementById(hash);
    if (!node) return;
    const timer = window.setTimeout(() => node.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    return () => window.clearTimeout(timer);
  }, [location.hash, visitId, catalog.length]);

  React.useEffect(() => {
    if (slug || visitId !== null) return;
    void api
      .publicEstablishments()
      .then((rows) => setPlaceCities(rows.map((row) => row.city).filter(Boolean)))
      .catch(() => undefined);
  }, [slug, visitId]);

  React.useEffect(() => {
    if (slug || visitId !== null) return;
    void api
      .publicEstablishments(catalogSearch)
      .then((rows) => {
        setCatalog(rows);
        setCatalogError(null);
      })
      .catch(() => setCatalogError("Les logements n’ont pas pu être chargés."));
  }, [slug, visitId, catalogSearch]);

  const chooseLodging = (id: string) => {
    const lodging = catalog.find((row) => row.id === id);
    if (!lodging?.slug) {
      setCatalogError("Ce logement n’est plus disponible.");
      return;
    }
    setChoosingId(id);
    navigate(`/logement/${lodging.slug}${catalogSearchQuery(catalogSearch)}`);
    setChoosingId(null);
  };

  const showAllLodgings = async () => {
    await api.clearPublicEstablishment();
    navigate(`/${catalogSearchQuery(catalogSearch)}`);
  };

  React.useEffect(() => {
    if (!lodgingReady) return;
    let cancelled = false;
    void (async () => {
      const s = await api.publicSettings();
      if (cancelled) return;
      setSettings(s);
      const c = await api.publicCalendar();
      if (cancelled) return;
      setCal(c);
      const p = await api.publicPortfolio();
      if (cancelled) return;
      setPortfolio(p);
      try {
        const promos = await api.publicStayPromoRules();
        if (!cancelled) setStayPromos(Array.isArray(promos) ? promos : []);
      } catch {
        if (!cancelled) setStayPromos([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [lodgingReady, visitId]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const mql = window.matchMedia("(min-width: 768px)");
    const onChange = () => setWide(mql.matches);
    onChange();
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    }
    // Safari fallback
    mql.addListener(onChange);
    return () => mql.removeListener(onChange);
  }, []);

  React.useEffect(() => {
    if (!select) {
      setPricingPreview(null);
      setPricingPreviewLoading(false);
      setPricingPreviewError(null);
      return;
    }
    let cancelled = false;
    setPricingPreviewLoading(true);
    setPricingPreview(null);
    setPricingPreviewError(null);
    void api
      .publicBookingPricingPreview({ startDate: select.start, endDate: select.end })
      .then((p) => {
        if (!cancelled) {
          setPricingPreview(p);
          setPricingPreviewError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPricingPreview(null);
          setPricingPreviewError("Impossible de calculer le tarif pour ces dates.");
        }
      })
      .finally(() => {
        if (!cancelled) setPricingPreviewLoading(false);
      });

    const rafOuter = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (cancelled) return;
        demandeRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafOuter);
    };
  }, [select]);

  React.useEffect(() => {
    if (!lodgingReady) return;
    if (!catalogSearch.arrival || !catalogSearch.departure) return;
    setSelect({ start: catalogSearch.arrival, end: catalogSearch.departure });
    if (catalogSearch.travelers) {
      setNotes((current) => current || `Nombre de voyageurs : ${catalogSearch.travelers}`);
    }
  }, [lodgingReady, catalogSearch.arrival, catalogSearch.departure, catalogSearch.travelers]);

  const events = React.useMemo(() => {
    if (!cal) return [];
    const bookingEvents = (cal.bookings ?? []).map((b, i) => ({
      id: `b:${rangeKey(b)}:${i}`,
      start: b.startDate,
      end: b.endDate,
      allDay: true,
      display: "background" as const,
      classNames: ["sdg-home-unavail-bg"]
    }));
    const blockEvents = (cal.blocks ?? []).map((blk, i) => ({
      id: `blk:${rangeKey(blk)}:${i}`,
      start: blk.startDate,
      end: blk.endDate,
      allDay: true,
      display: "background" as const,
      classNames: ["sdg-home-unavail-bg"]
    }));
    return [...bookingEvents, ...blockEvents];
  }, [cal]);

  const blockedByDay = React.useMemo(() => {
    const set = new Set<string>();
    for (const blk of cal?.blocks ?? []) {
      const start = new Date(blk.startDate);
      const end = new Date(blk.endDate);
      if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) continue;
      for (let d = new Date(start); d < end; d = addDaysLocal(d, 1)) {
        set.add(localDayKey(d));
      }
    }
    return set;
  }, [cal]);

  /** Nuitées déjà réservées (affichage + interaction calendrier accueil) — statut opaque = indisponible. */
  const bookingStatusByDay = React.useMemo(() => {
    const map = new Map<string, "CONFIRMED" | "PENDING">();
    for (const b of cal?.bookings ?? []) {
      const start = new Date(b.startDate);
      const end = new Date(b.endDate);
      if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) continue;
      for (let d = new Date(start); d < end; d = addDaysLocal(d, 1)) {
        map.set(localDayKey(d), "CONFIRMED");
      }
    }
    return map;
  }, [cal]);

  const priceByDay = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const dc of cal?.dayConfigs ?? []) {
      const utcKey = dbNightYmd(dc.date);
      const locKey = localDayKey(new Date(dc.date));
      map.set(utcKey, dc.priceCents);
      if (locKey !== utcKey) map.set(locKey, dc.priceCents);
    }
    return map;
  }, [cal]);

  const nightHasListedPrice = React.useCallback(
    (ymd: string) =>
      typeof priceByDay.get(ymd.slice(0, 10)) === "number" ||
      typeof priceByDay.get(dbNightYmd(`${ymd.slice(0, 10)}T12:00:00.000Z`)) === "number",
    [priceByDay]
  );

  const arrivalForbiddenByDay = React.useMemo(() => {
    const set = new Set<string>();
    for (const dc of cal?.dayConfigs ?? []) {
      if (dc.arrivalAllowed !== false) continue;
      const utcKey = dbNightYmd(dc.date);
      const locKey = localDayKey(new Date(dc.date));
      set.add(utcKey);
      if (locKey !== utcKey) set.add(locKey);
    }
    return set;
  }, [cal]);

  const departureForbiddenByDay = React.useMemo(() => {
    const set = new Set<string>();
    for (const dc of cal?.dayConfigs ?? []) {
      if (dc.departureAllowed !== false) continue;
      const utcKey = dbNightYmd(dc.date);
      const locKey = localDayKey(new Date(dc.date));
      set.add(utcKey);
      if (locKey !== utcKey) set.add(locKey);
    }
    return set;
  }, [cal]);

  const departureForbiddenForCheckoutYmd = React.useCallback(
    (checkoutYmd: string) =>
      departureForbiddenByDay.has(checkoutYmd) ||
      departureForbiddenByDay.has(dbNightYmd(`${checkoutYmd.slice(0, 10)}T12:00:00.000Z`)),
    [departureForbiddenByDay]
  );

  /** Première nuit à partir de l’arrivée qui n’est pas réservable (borne max du jour de départ FC). */
  const firstUnavailableNightFromArrivalYmd = React.useCallback(
    (arrivalYmd: string): string | null => {
      const start = arrivalYmd.slice(0, 10);
      const nightUnavailableForStay = (k: string) =>
        blockedByDay.has(k) || bookingStatusByDay.has(k) || !nightHasListedPrice(k);
      let d = start;
      for (let i = 0; i < 800; i++) {
        if (nightUnavailableForStay(d)) return d;
        d = addWallDaysYmd(d, 1);
      }
      return null;
    },
    [blockedByDay, bookingStatusByDay, nightHasListedPrice]
  );

  /** Dernier jour de départ FC cliquable (même logique qu’après clamp + repli départ interdit). */
  const maxCheckoutHintYmd = React.useCallback(
    (arrivalYmd: string): string | null => {
      const start = arrivalYmd.slice(0, 10);
      const firstBad = firstUnavailableNightFromArrivalYmd(start);
      if (!firstBad || !(firstBad > start)) return null;
      let ck = firstBad;
      while (ck > start && departureForbiddenForCheckoutYmd(ck)) {
        ck = addWallDaysYmd(ck, -1);
      }
      return ck > start ? ck : null;
    },
    [firstUnavailableNightFromArrivalYmd, departureForbiddenForCheckoutYmd]
  );

  /** Un seul mode de sélection : 1er clic = arrivée, 2e clic = départ (toutes largeurs ; pas de glisser). */
  const [clickStart, setClickStart] = React.useState<string | null>(null); // YYYY-MM-DD (calendrier local FC)
  const onDateClick = (arg: DateClickArg) => {
    if (!arg.dateStr) return;
    setOk(null);
    setError(null);

    const dayKey = arg.dateStr.slice(0, 10);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const clicked = new Date(arg.date);
    clicked.setHours(0, 0, 0, 0);
    if (clicked < today) {
      setError("Impossible de choisir une date passée.");
      return;
    }

    let anchorKey = clickStart;
    if (select) {
      calRef.current?.getApi()?.unselect();
      setSelect(null);
      setClickStart(null);
      anchorKey = null;
    }

    if (!anchorKey) {
      if (blockedByDay.has(dayKey)) {
        setError("Cette date est dans une période indisponible (bloquée par le propriétaire).");
        return;
      }
      if (bookingStatusByDay.has(dayKey)) {
        setError("Cette date est déjà réservée ou en demande.");
        return;
      }
      if (!nightHasListedPrice(dayKey)) {
        setError("Choisis uniquement une date d’arrivée où un tarif est affiché.");
        return;
      }
      setClickStart(dayKey);
      const calApi = calRef.current?.getApi();
      if (calApi) {
        const endEx = `${addWallDaysYmd(dayKey, 1)}T00:00:00.000Z`;
        calApi.select(new Date(`${dayKey}T00:00:00.000Z`), new Date(endEx));
      }
      return;
    }

    /** 2e clic = jour réel du départ (sans nuitée ce jour-là). Bornes FC [arrivee, depart). */
    const [startKeyFinal, rawCheckoutYmd] = anchorKey <= dayKey ? [anchorKey, dayKey] : [dayKey, anchorKey];

    if (!(rawCheckoutYmd > startKeyFinal)) {
      setError("La date de départ doit être après la date d’arrivée.");
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    const firstBad = firstUnavailableNightFromArrivalYmd(startKeyFinal);
    if (firstBad != null && !(firstBad > startKeyFinal)) {
      setError(
        "Impossible de réserver : la première nuit à partir de cette arrivée est déjà indisponible ou sans tarif affiché."
      );
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    let checkoutYmd = rawCheckoutYmd;
    if (firstBad != null && rawCheckoutYmd > firstBad) {
      checkoutYmd = firstBad;
      setOk(
        "La date de départ a été ajustée au dernier jour possible : ta dernière nuit est la veille du premier jour indisponible (bloqué, en demande ou sans tarif)."
      );
    }

    const arrivalOk =
      !arrivalForbiddenByDay.has(startKeyFinal) &&
      !arrivalForbiddenByDay.has(dbNightYmd(`${startKeyFinal}T12:00:00.000Z`));

    if (!arrivalOk) {
      setError("Arrivée non autorisée à cette date. Choisis un autre jour de début.");
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    while (checkoutYmd > startKeyFinal && departureForbiddenForCheckoutYmd(checkoutYmd)) {
      checkoutYmd = addWallDaysYmd(checkoutYmd, -1);
    }
    if (!(checkoutYmd > startKeyFinal)) {
      setError("Aucune fin de séjour possible : les jours de départ autorisés ne permettent pas ce créneau.");
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    const lastNightKey = addWallDaysYmd(checkoutYmd, -1);
    const tariffNights = eachNightInclusive(startKeyFinal, lastNightKey);
    if (tariffNights.some((k) => blockedByDay.has(k) || bookingStatusByDay.has(k))) {
      setError("La période chevauche des jours indisponibles (bloqués ou déjà réservés).");
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }
    if (!tariffNights.every((k) => nightHasListedPrice(k))) {
      setError("Chaque nuitée du séjour doit afficher un tarif (le jour du départ n’est pas compté en nuit).");
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    if (departureForbiddenForCheckoutYmd(checkoutYmd)) {
      setError("Départ non autorisé à cette date (jour du départ). Choisis une autre fin de séjour.");
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    const selStart = new Date(`${startKeyFinal}T00:00:00.000Z`);
    const selEnd = new Date(`${checkoutYmd}T00:00:00.000Z`);

    calRef.current?.getApi()?.select(selStart, selEnd);
    setSelect({
      start: `${startKeyFinal}T00:00:00.000Z`,
      end: `${checkoutYmd}T00:00:00.000Z`
    });
    setClickStart(null);
  };

  const submit = async () => {
    if (!select) return;
    const bookedNights = eachNightBetween(select.start, select.end);
    if (bookedNights.some((k) => blockedByDay.has(k) || bookingStatusByDay.has(k))) {
      setError("La période chevauche des jours indisponibles (bloqués ou déjà réservés).");
      return;
    }
    if (bookedNights.length === 0 || !bookedNights.every((k) => nightHasListedPrice(k))) {
      setError("La période doit inclure uniquement des nuitées avec tarif affiché.");
      return;
    }
    if (settings?.maintenanceMode) {
      setError("Les réservations sont temporairement suspendues.");
      return;
    }
    const minNights = Number(settings?.minNights ?? 1);
    if (Number.isFinite(minNights) && bookedNights.length < minNights) {
      setError(
        minNights <= 1
          ? "Ce séjour est plus court que la durée minimale du logement."
          : `Ce logement demande au moins ${minNights} nuits.`
      );
      return;
    }
    const isClientAuthed = state.status === "authed" && state.me.role === "CLIENT";
    if (!isClientAuthed) {
      if (!guestName.trim() || !guestEmail.trim() || !guestPhone.trim()) {
        setError("Nom, email et téléphone sont obligatoires pour envoyer une demande.");
        return;
      }
    }
    setError(null);
    setOk(null);
    setSubmitting(true);
    try {
      if (isClientAuthed) {
        await api.createBooking({
          startDate: select.start,
          endDate: select.end,
          notes: notes || undefined,
          equipment: equipment || undefined
        });
        setOk("Demande envoyée. Tu peux la voir dans « Mes réservations » ; l’admin est notifié dans la messagerie interne.");
      } else {
        await api.publicBookingRequest({
          startDate: select.start,
          endDate: select.end,
          name: guestName.trim(),
          email: guestEmail.trim(),
          phone: guestPhone.trim(),
          notes: notes || undefined,
          equipment: equipment || undefined
        });
        setOk("Demande envoyée. L’admin est notifié dans la messagerie interne (Messages).");
      }
      setSelect(null);
      setClickStart(null);
      calRef.current?.getApi()?.unselect();
      setNotes("");
      setEquipment("");
      setGuestName("");
      setGuestEmail("");
      setGuestPhone("");
      const c = await api.publicCalendar();
      setCal(c);
      await refresh();
    } catch (e: unknown) {
      const parsed = readApiError(e);
      if (parsed.issues.length) {
        const first = parsed.issues[0];
        const where = first?.path?.length ? ` (${first.path.join(".")})` : "";
        setError(`${first?.message ?? "Validation invalide"}${where}`);
      } else {
        setError(bookingRequestError(parsed.code));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const cancelHomeCalendarSelection = React.useCallback(() => {
    setSelect(null);
    setClickStart(null);
    calRef.current?.getApi()?.unselect();
  }, []);

  const calendarFetchTimerRef = React.useRef<number | null>(null);

  const onCalendarDatesSet = React.useCallback((info: { start: Date; end: Date }) => {
    if (calendarFetchTimerRef.current != null) window.clearTimeout(calendarFetchTimerRef.current);
    calendarFetchTimerRef.current = window.setTimeout(() => {
      calendarFetchTimerRef.current = null;
      const visibleStart = localDayKey(info.start);
      const endExclusive = localDayKey(info.end);
      const lastVisible = addWallDaysYmd(endExclusive, -1);
      const fetchFrom = addWallDaysYmd(visibleStart, -45);
      const fetchTo = addWallDaysYmd(lastVisible, 45);
      void api.publicCalendar(fetchFrom, fetchTo).then((raw) => {
        const c = raw as CalendarData;
        setCal((prev) => mergeCalendarData(prev, c));
      });
    }, 350);
  }, []);

  React.useEffect(() => {
    return () => {
      if (calendarFetchTimerRef.current != null) window.clearTimeout(calendarFetchTimerRef.current);
    };
  }, []);

  if (state.status === "loading" || visitId === undefined) {
    return <div className="sdg-container py-16 text-sm font-semibold text-slate-700">Chargement…</div>;
  }

  if (lodgingMissing) {
    return (
      <div className="sdg-container py-16">
        <h1 className="text-2xl font-extrabold text-slate-900">Logement introuvable</h1>
        <p className="mt-2 text-sm text-slate-600">Ce logement n’est pas disponible.</p>
        <button type="button" className="sdg-btn-primary mt-4" onClick={() => navigate("/")}>
          Voir les logements
        </button>
      </div>
    );
  }

  if (visitId === null) {
    const proposeLodging = () => {
      if (isManager) navigate("/admin/etablissements#nouveau");
      else navigate("/connexion", { state: { next: "/admin/etablissements#nouveau" } });
    };

    return (
      <>
          <section className="sdg-photo-hero" aria-labelledby="sdg-catalog-hero-title">
            <div className="sdg-photo-hero__shade" />
            <div className="sdg-container sdg-photo-hero__content">
              <button type="button" className="sdg-free-badge" onClick={proposeLodging}>
                <span className="sdg-free-badge__dot" aria-hidden />
                Inscris ton logement, c’est gratuit
                <span aria-hidden>→</span>
              </button>
              <h1 id="sdg-catalog-hero-title" className="sdg-photo-hero__title">
                <span>Louez autrement.</span>{" "}
                <span>Directement.</span>{" "}
                <em>Humainement.</em>
              </h1>
              <p className="sdg-photo-hero__lead">
                Avec balaruc.fr, trouvez ou proposez un logement sans intermédiaire, en toute confiance.
              </p>
              <ul className="sdg-photo-hero__points">
                <li>
                  <strong>Contact direct</strong>
                  <span>Sans intermédiaire</span>
                </li>
                <li>
                  <strong>Relation humaine</strong>
                  <span>Un échange en toute confiance</span>
                </li>
                <li>
                  <strong>0&nbsp;€ de frais</strong>
                  <span>Sans frais de plateforme</span>
                </li>
              </ul>
              <div className="sdg-photo-hero__actions">
                <button
                  type="button"
                  className="sdg-photo-hero__find"
                  onClick={() => document.getElementById("sdg-catalog")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  Trouver un logement
                </button>
                <button type="button" className="sdg-photo-hero__offer" onClick={proposeLodging}>
                  Proposer mon bien
                </button>
              </div>
            </div>
            <div className="sdg-container sdg-photo-hero__search">
              <CatalogSearchBar
                cities={placeCities}
                initial={catalogSearch}
                onSearch={(criteria) => {
                  saveCatalogSearch(criteria);
                  setCatalogSearch(criteria);
                  navigate(`/${catalogSearchQuery(criteria)}`);
                  document.getElementById("sdg-catalog")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              />
            </div>
          </section>
        <div className="sdg-container py-8">
          {catalogError ? <div className="mx-auto mb-4 max-w-xl rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{catalogError}</div> : null}
          <div className="sdg-path-grid">
            <article className="sdg-path-card sdg-path-card--tenant">
              <div className="sdg-path-card__copy">
                <h2>Vous êtes locataire ?</h2>
                <p>Découvrez notre sélection de logements et contactez directement les propriétaires.</p>
                <button
                  type="button"
                  className="sdg-path-card__btn"
                  onClick={() => document.getElementById("sdg-catalog")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  Trouver un logement
                </button>
              </div>
              <img src="/path-tenant.jpg" alt="" />
            </article>
            <article className="sdg-path-card sdg-path-card--owner">
              <div className="sdg-path-card__copy">
                <h2>Vous êtes propriétaire ?</h2>
                <p>Rejoignez une communauté de confiance et louez votre bien en toute simplicité.</p>
                <button type="button" className="sdg-path-card__btn" onClick={proposeLodging}>
                  Proposer mon bien
                </button>
              </div>
              <img src="/path-owner.jpg" alt="" />
            </article>
          </div>
          <div className="mt-2">
            <RingCarousel
              items={catalog.map((lodging) => ({
                id: lodging.id,
                establishmentId: lodging.id,
                name: lodging.name,
                src: lodging.coverUrl ? mediaUrl(lodging.coverUrl) : undefined,
                kind: "lodging" as const
              }))}
              choosingId={choosingId}
              onSelect={(id) => chooseLodging(id)}
              onPromoSelect={proposeLodging}
            />
          </div>
          <section id="sdg-carte" className="sdg-explore" aria-labelledby="sdg-explore-title">
            <img src="/explore-region.jpg" alt="" />
            <div>
              <h2 id="sdg-explore-title">Explorez la région</h2>
              <p>Découvrez Balaruc-les-Bains et ses environs sur notre carte interactive.</p>
              <button
                type="button"
                className="sdg-explore__btn"
                onClick={() => document.getElementById("sdg-carte-map")?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                Voir la carte
              </button>
            </div>
          </section>
          <div id="sdg-carte-map" className="mt-2">
            <EstablishmentsMap
              establishments={catalog}
              choosingId={choosingId}
              actionLabel="Voir ce logement"
              onSelect={(id) => chooseLodging(id)}
            />
          </div>
          <div className="sdg-catalog-heading-row">
            <h2 id="sdg-catalog" className="sdg-catalog-heading">
              Nos logements en vedette
            </h2>
            <button
              type="button"
              className="sdg-catalog-heading-link"
              onClick={() => document.getElementById("sdg-catalog")?.scrollIntoView({ behavior: "smooth", block: "start" })}
            >
              Voir tous les logements
            </button>
          </div>
          {catalogSearchSummary(catalogSearch) ? (
            <p className="sdg-catalog-search-summary">{catalogSearchSummary(catalogSearch)}</p>
          ) : null}
          {hasCatalogSearch(catalogSearch) ? (
            <p className="mt-2 text-sm font-semibold text-slate-700">
              {catalog.length} logement{catalog.length > 1 ? "s" : ""} correspond{catalog.length > 1 ? "ent" : ""}
            </p>
          ) : null}
          <div className="sdg-catalog-grid">
            {catalog.map((lodging) => (
              <article key={lodging.id} className="sdg-listing-card">
                <div className="sdg-listing-card__media">
                  {lodging.coverUrl ? (
                    <img
                      src={mediaUrl(lodging.coverUrl)}
                      alt=""
                      onError={(event) => {
                        event.currentTarget.style.display = "none";
                      }}
                    />
                  ) : null}
                </div>
                <div className="sdg-listing-card__body">
                  <div className="sdg-listing-card__top">
                    <h3 className="sdg-listing-card__title">{lodging.name}</h3>
                    <p className="sdg-listing-card__price">{catalogPriceLabel(lodging.priceFrom)}</p>
                  </div>
                  {lodging.city ? <p className="sdg-listing-card__city">{lodging.city}</p> : null}
                  <p className="sdg-listing-card__kind">
                    {lodging.rentalKind === "UNFURNISHED_MONTHLY" ? "Location au mois" : "Meublé de tourisme"}
                  </p>
                  {lodging.summary ? <p className="sdg-listing-card__summary">{lodging.summary}</p> : null}
                  {catalogFacts(lodging.surfaceM2, lodging.equipments) ? (
                    <p className="sdg-listing-card__facts">{catalogFacts(lodging.surfaceM2, lodging.equipments)}</p>
                  ) : null}
                  <button
                    type="button"
                    className="sdg-btn-primary mt-4"
                    disabled={choosingId === lodging.id}
                    onClick={() => chooseLodging(lodging.id)}
                  >
                    {choosingId === lodging.id ? "Ouverture…" : "Voir ce logement"}
                  </button>
                </div>
              </article>
            ))}
            <article className="sdg-owner-cta">
              <p className="sdg-owner-cta__kicker">Votre Studio ici ?</p>
              <h3 className="sdg-owner-cta__title">Proposez votre logement</h3>
              <p className="sdg-owner-cta__text">
                Rejoignez les propriétaires de Balaruc-les-Bains et recevez des demandes 100&nbsp;% en direct, sans
                intermédiaire.
              </p>
              <button type="button" className="sdg-owner-cta__btn" onClick={proposeLodging}>
                Déposer mon annonce
              </button>
            </article>
          </div>
          {catalog.length === 0 && !catalogError ? (
            <div className="mt-6">
              <p className="text-sm text-slate-600">
                {hasCatalogSearch(catalogSearch)
                  ? "Aucun logement ne correspond."
                  : "Aucun logement à afficher pour le moment."}
              </p>
              {hasCatalogSearch(catalogSearch) ? (
                <button
                  type="button"
                  className="sdg-btn-soft mt-3"
                  onClick={() => {
                    const empty = { place: "", arrival: "", departure: "", stayKind: "" as const, travelers: "" as const };
                    saveCatalogSearch(empty);
                    setCatalogSearch(empty);
                    navigate("/");
                  }}
                >
                  Réinitialiser la recherche
                </button>
              ) : null}
            </div>
          ) : null}
          <section className="sdg-trust" aria-labelledby="sdg-trust-title">
            <h2 id="sdg-trust-title">Une plateforme de confiance</h2>
            <ul>
              <li>Nous ne louons pas les biens</li>
              <li>Nous n’encaissons pas d’argent</li>
              <li>Des échanges directs et sécurisés</li>
            </ul>
            <p className="sdg-trust__slogan">Une autre façon de louer !</p>
          </section>
          <section id="comment-ca-marche" className="sdg-how" aria-labelledby="sdg-how-title">
            <h2 id="sdg-how-title" className="sdg-how__title">
              Comment ça marche
            </h2>
            <ol className="sdg-how__list">
              <li>
                <span>1</span>
                <h3>Trouver un studio</h3>
                <p>Parcours les logements de Balaruc-les-Bains et ouvre celui qui correspond à ton séjour.</p>
              </li>
              <li>
                <span>2</span>
                <h3>Discuter par messagerie</h3>
                <p>Écris au propriétaire en direct pour les dates, les questions et les détails du séjour.</p>
              </li>
              <li>
                <span>3</span>
                <h3>Réserver au prix juste</h3>
                <p>Envoie ta demande sans commission : le tarif reste celui du propriétaire, sans frais de plateforme.</p>
              </li>
            </ol>
          </section>
          {state.status !== "authed" ? (
            <section className="sdg-join" aria-labelledby="sdg-join-title">
              <div>
                <h2 id="sdg-join-title">Rejoignez dès maintenant la communauté</h2>
                <p>balaruc.fr, la location en toute simplicité.</p>
              </div>
              <button type="button" className="sdg-join__btn" onClick={() => navigate("/inscription")}>
                Créer un compte
              </button>
            </section>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <>
      {submitting ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-busy="true"
          aria-labelledby="sdg-submitting-title"
        >
          <div className="sdg-card max-w-sm rounded-2xl px-6 py-5 text-center shadow-xl">
            <p id="sdg-submitting-title" className="text-sm font-semibold text-slate-800">
              Traitement en cours
            </p>
          </div>
        </div>
      ) : null}
      <div className="sdg-container pt-10 pb-6">
        <div className="sdg-lodging-hero">
          <img src="/devi.svg" alt="Dévi, la mascotte" className="sdg-lodging-hero__mark" />
          {settings?.city?.trim() ? <p className="sdg-lodging-hero__city">{settings.city.trim()}</p> : null}
          <h1 className="sdg-catalog-hero__title">{settings?.studioName ?? "Studio des Grenadiers"}</h1>
          <button type="button" className="sdg-btn-soft mt-3" onClick={() => void showAllLodgings()}>
            Tous les logements
          </button>
        </div>
        {lodgingDescription.trim() ? (
          <p className="mt-4 max-w-3xl text-sm leading-relaxed text-slate-700">{lodgingDescription.trim()}</p>
        ) : null}
        {greetFirstName ? (
          <p className="mt-2 text-base font-semibold tracking-tight text-water-900 md:text-lg" lang="fr">
            Bonjour {greetFirstName}
          </p>
        ) : null}
        {heroPoints.length > 0 ? (
          <ul className={`sdg-hero-points ${greetFirstName ? "mt-4" : "mt-3"}`}>
            {heroPoints.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        ) : null}

        {settings?.maintenanceMode ? (
          <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-950">
            Les réservations sont temporairement suspendues. Le calendrier reste consultable.
          </div>
        ) : null}
        {Number(settings?.minNights) > 1 ? (
          <p className="mt-3 text-sm text-slate-600">Séjour minimum : {Number(settings?.minNights)} nuits.</p>
        ) : null}

        {stayPromos.length > 0 ? (
          <div className="sdg-card mt-6 border-emerald-200/70 bg-gradient-to-br from-emerald-50/90 via-white to-sun-50/40 p-4 md:p-5">
            <div className="sdg-promo-hero-title px-1">Promotion sur la durée du séjour</div>
            <ul className="mt-4 space-y-2">
              {stayPromos.map((rule) => {
                const from = formatDdMmYyyyUtc(rule.validFrom);
                const to = formatDdMmYyyyUtc(rule.validToInclusive);
                const n = rule.minStayNights;
                const nuitLabel = n <= 1 ? "1 nuit consécutive" : `${n} nuits consécutives minimum`;
                return (
                  <li
                    key={rule.id}
                    className="rounded-2xl border border-emerald-100/90 bg-white/70 px-3 py-2.5 text-sm text-slate-900 shadow-sm backdrop-blur-sm md:px-4 md:py-3"
                  >
                    <span className="font-semibold text-emerald-950">
                      Du {from} au {to}
                    </span>
                    <span className="text-slate-800">
                      {" "}
                      · {rule.promoPercent} % de réduction
                      {rule.label?.trim() ? <> — {rule.label.trim()}</> : null} · {nuitLabel}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="sdg-promo-reduction-hint">
              La réduction s'appliquera une fois les dates sélectionnées.
            </p>
          </div>
        ) : null}

        {/* Portfolio — carrousel peek (mobile first) */}
        <div className="mt-6 p-0">
          <div className="mt-4">
            <PeekCarousel
              items={portfolio.map((m, i) => ({
                id: m.id,
                src: mediaUrl(m.url ?? m.publicUrl ?? ""),
                alt: m.title?.trim() || `Photo du logement ${i + 1}`,
                type: m.type
              }))}
            />
          </div>
        </div>

      </div>

      <div className="sdg-container pb-10">
        <div className="sdg-card sdg-home-calendar p-3 md:p-5">
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 text-left"
            aria-expanded={bookingOpen}
            onClick={() => setBookingOpen((open) => !open)}
          >
            <span className="text-sm font-extrabold tracking-tight text-slate-900">Réserver une période</span>
            <span aria-hidden className="text-[3.375rem] leading-none text-slate-500">
              {bookingOpen ? "−" : "+"}
            </span>
          </button>
          {bookingOpen ? (
          <>
          <div className="mb-4 mt-4 border-b border-slate-200/80 pb-4">
            <p className="text-center text-sm font-semibold text-slate-700 md:text-left">
              Cliquez sur une date d'arrivée et de départ
            </p>
            <p className="mt-1.5 text-center text-sm font-semibold text-rose-700 md:text-left">
              Les jours en rose = nuits déjà prises. Le jour du départ peut être un jour rose : tu pars ce jour-là sans y
              dormir.
            </p>
            <div className="mt-1 text-sm text-slate-600">
              <span className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-1 text-xs text-slate-600 md:justify-start">
                <span className="inline-flex items-center gap-1.5">
                  <NoEntryIcon title="Jour où une arrivée est impossible" className="text-sky-700" /> Arrivée impossible
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <NoEntryIcon title="Jour où un départ est impossible" className="text-rose-700" /> Départ impossible
                </span>
              </span>
            </div>
          </div>
          <FullCalendar
            ref={calRef}
            plugins={[dayGridPlugin, interactionPlugin, multiMonthPlugin]}
            initialView={wide ? "multiMonthTwoMonth" : "dayGridMonth"}
            views={{
              multiMonthTwoMonth: { type: "multiMonth", duration: { months: 2 } }
            }}
            multiMonthMaxColumns={wide ? 2 : 1}
            multiMonthMinWidth={320}
            locale="fr"
            headerToolbar={{
              start: "title",
              center: "",
              end: "prev next"
            }}
            height="auto"
            fixedWeekCount
            showNonCurrentDates={false}
            selectable={false}
            dateClick={onDateClick}
            datesSet={onCalendarDatesSet}
            events={events}
            validRange={{
              start: (() => {
                const d = new Date();
                d.setHours(0, 0, 0, 0);
                return d;
              })()
            }}
            dayCellClassNames={(arg) => {
              const classes: string[] = [];
              const today = new Date();
              today.setHours(0, 0, 0, 0);
              const d = new Date(arg.date);
              d.setHours(0, 0, 0, 0);
              const cellYmd = fcCellYmd(arg);
              const pickingCheckout = !select && clickStart != null;
              const checkoutBoundaryYmd = pickingCheckout && clickStart ? maxCheckoutHintYmd(clickStart) : null;
              const isCheckoutBoundary =
                Boolean(checkoutBoundaryYmd && checkoutBoundaryYmd === cellYmd && clickStart != null && checkoutBoundaryYmd > clickStart);

              if (blockedByDay.has(cellYmd)) classes.push("sdg-blocked-day");
              const st = bookingStatusByDay.get(cellYmd);
              if (st === "CONFIRMED") classes.push("sdg-booked-day");
              else if (st === "PENDING") classes.push("sdg-booked-day-pending");
              if (d < today) classes.push("sdg-past-day");
              else if (!isCheckoutBoundary && (!priceByDay.has(cellYmd) || blockedByDay.has(cellYmd) || st != null)) {
                classes.push("sdg-home-no-price");
              }
              if (isCheckoutBoundary) classes.push("sdg-home-checkout-boundary-day");
              return classes;
            }}
            dayCellContent={(arg) => {
              const cellYmd = fcCellYmd(arg);
              const bookingSt = bookingStatusByDay.get(cellYmd);
              const pickingCheckout = !select && clickStart != null;
              const checkoutBoundaryYmd = pickingCheckout && clickStart ? maxCheckoutHintYmd(clickStart) : null;
              const isCheckoutBoundary =
                Boolean(checkoutBoundaryYmd && checkoutBoundaryYmd === cellYmd && clickStart != null && checkoutBoundaryYmd > clickStart);

              const hidePrice = blockedByDay.has(cellYmd) || bookingSt != null;
              const priceCents = hidePrice ? undefined : priceByDay.get(cellYmd);
              const noArrival = arrivalForbiddenByDay.has(cellYmd);
              const noDeparture = departureForbiddenByDay.has(cellYmd);
              const arrivalYmd = select?.start.slice(0, 10) ?? null;
              const departureYmd = select?.end.slice(0, 10) ?? null;
              const pendingArrivalYmd = clickStart && !select ? clickStart : null;
              let showNoArrivalIcon = noArrival;
              let showNoDepartureIcon = noDeparture;
              if (pickingCheckout && clickStart) {
                showNoArrivalIcon = noArrival && cellMatchesLabelYmd(arg, clickStart);
                showNoDepartureIcon = noDeparture && !isCheckoutBoundary;
              } else if (select && arrivalYmd && departureYmd) {
                showNoArrivalIcon = noArrival && cellMatchesLabelYmd(arg, arrivalYmd);
                showNoDepartureIcon = noDeparture && cellMatchesLabelYmd(arg, departureYmd);
              }
              const showArrival =
                cellMatchesLabelYmd(arg, arrivalYmd) || cellMatchesLabelYmd(arg, pendingArrivalYmd);
              const showDeparture = departureYmd ? cellMatchesLabelYmd(arg, departureYmd) : false;
              const strikeDeparturePrice = showDeparture && typeof priceCents === "number";
              return (
                <div className="flex min-h-[40px] w-full flex-col items-end gap-0.5">
                  <div className="flex w-full items-start justify-between gap-1">
                    <div className="text-xs font-extrabold text-slate-900">{arg.dayNumberText}</div>
                    {(showNoArrivalIcon || showNoDepartureIcon) && (
                      <div className="flex shrink-0 items-center gap-0.5">
                        {showNoArrivalIcon ? (
                          <NoEntryIcon title="Arrivée impossible ce jour-là" className="text-sky-700" />
                        ) : null}
                        {showNoDepartureIcon ? (
                          <NoEntryIcon title="Départ impossible ce jour-là" className="text-rose-700" />
                        ) : null}
                      </div>
                    )}
                  </div>
                  {typeof priceCents === "number" ? (
                    <div
                      className={`mt-0.5 rounded-md bg-sun-100 px-1.5 py-0.5 text-[11px] font-extrabold text-slate-900 ${
                        strikeDeparturePrice ? "ring-1 ring-slate-400/60" : ""
                      }`}
                      title={strikeDeparturePrice ? "Tarif barré : pas de nuitée ce jour (jour du départ)" : undefined}
                    >
                      <span className={strikeDeparturePrice ? "line-through decoration-2 decoration-slate-700" : undefined}>
                        {(priceCents / 100).toFixed(0)}€
                      </span>
                    </div>
                  ) : null}
                  {isCheckoutBoundary ? (
                    <div className="mt-0.5 w-full rounded-md border border-emerald-500/80 bg-emerald-50/95 px-1 py-0.5 text-center text-[10px] font-extrabold leading-tight text-emerald-900 md:text-[11px]">
                      Départ possible
                    </div>
                  ) : null}
                  {(showArrival || showDeparture) && (
                    <div className="mt-0.5 w-full space-y-0.5 text-center leading-tight">
                      {showArrival ? (
                        <div className="text-[10px] font-extrabold text-red-600 md:text-[11px]">Arrivée</div>
                      ) : null}
                      {showDeparture ? (
                        <div className="text-[10px] font-extrabold text-red-600 md:text-[11px]">Départ</div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            }}
          />
          </>
          ) : null}
        </div>

        {select && (
          <div
            ref={demandeRef}
            id="sdg-demande-reservation"
            className="sdg-card mt-4 scroll-mt-24 p-4 md:scroll-mt-28 md:p-5"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
              <div>
                <div className="text-base font-extrabold tracking-tight text-slate-900">Demande de réservation</div>
                <div className="mt-1 text-sm text-slate-600">
                  <span className="font-semibold">Du</span> {formatDdMmYyyyUtc(select.start)}{" "}
                  <span className="font-semibold">au</span> {formatDdMmYyyyUtc(select.end)}{" "}
                  <span className="font-normal text-slate-500">(jour du départ)</span>
                </div>
              </div>
              <button type="button" className="sdg-btn-soft self-end sm:self-auto" onClick={cancelHomeCalendarSelection}>
                Fermer
              </button>
            </div>

            {(pricingPreviewLoading || pricingPreviewError) && (
              <div className="mt-4 space-y-2">
                {pricingPreviewLoading ? (
                  <div className="rounded-2xl border border-slate-200/90 bg-white/60 px-4 py-3 text-sm font-semibold text-slate-600">
                    Calcul du tarif…
                  </div>
                ) : null}
                {pricingPreviewError && !pricingPreviewLoading ? (
                  <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">{pricingPreviewError}</div>
                ) : null}
              </div>
            )}

            {pricingPreview ? (
              <div className="mt-4 rounded-2xl border border-emerald-100/90 bg-gradient-to-br from-white/98 to-emerald-50/40 p-4">
                <div className="text-sm font-extrabold tracking-tight text-slate-900">Récapitulatif</div>
                <div className="mt-2 space-y-1 text-sm text-slate-700">
                  <div>
                    <span className="font-semibold">Période :</span> du {formatDdMmYyyyUtc(pricingPreview.startKey)} au{" "}
                    {formatDdMmYyyyUtc(pricingPreview.endKey)}
                    <span className="text-slate-500"> — jour du départ</span>
                  </div>
                  <div>
                    <span className="font-semibold">Arrivée :</span> {formatDdMmYyyyUtc(pricingPreview.startKey)}
                    {settings?.checkInTime ? (
                      <span className="text-slate-800">
                        {" "}
                        à partir de <span className="font-semibold tabular-nums">{settings.checkInTime}</span>
                      </span>
                    ) : null}
                  </div>
                  <div>
                    <span className="font-semibold">Départ :</span> {formatDdMmYyyyUtc(pricingPreview.endKey)}
                    {settings?.checkOutTime ? (
                      <span className="text-slate-800">
                        {" "}
                        au plus tard à <span className="font-semibold tabular-nums">{settings.checkOutTime}</span>
                      </span>
                    ) : null}
                  </div>
                  <div>
                    <span className="font-semibold">Nuitées :</span> {pricingPreview.nightsCount}
                  </div>
                </div>
                {pricingPreview.priceOnRequest || pricingPreview.nights.some((n) => n.missingConfig) ? (
                  <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
                    Tarif sur demande : une ou plusieurs nuits n’ont pas encore de prix.
                  </div>
                ) : null}

                {!pricingPreview.priceOnRequest &&
                ((pricingPreview.totalPromoCents ?? 0) > 0 ||
                  (pricingPreview.stayPromo && (pricingPreview.totalStayPromoCents ?? 0) > 0)) ? (
                  <div className="mt-4 rounded-xl border border-emerald-200/90 bg-emerald-50/60 px-3 py-2.5">
                    <div className="text-xs font-extrabold uppercase tracking-wide text-emerald-950/90">Promotions</div>
                    <ul className="mt-2 space-y-1.5 text-sm text-slate-800">
                      {(pricingPreview.totalPromoCents ?? 0) > 0 ? (
                        <li className="flex justify-between gap-2">
                          <span>Promotions calendrier (nuits)</span>
                          <span className="shrink-0 font-extrabold tabular-nums text-emerald-800">
                            −{centsAsEuroIntegerStr(pricingPreview.totalPromoCents ?? 0)} €
                          </span>
                        </li>
                      ) : null}
                      {pricingPreview.stayPromo && (pricingPreview.totalStayPromoCents ?? 0) > 0 ? (
                        <li className="flex justify-between gap-2">
                          <span>
                            Promo séjour ({pricingPreview.stayPromo.promoPercent}%
                            {pricingPreview.stayPromo.label ? ` · ${pricingPreview.stayPromo.label}` : ""})
                          </span>
                          <span className="shrink-0 font-extrabold tabular-nums text-emerald-800">
                            −{centsAsEuroIntegerStr(pricingPreview.stayPromo.promoCents ?? 0)} €
                          </span>
                        </li>
                      ) : null}
                    </ul>
                  </div>
                ) : pricingPreview.priceOnRequest ? null : (
                  <p className="mt-3 text-sm text-slate-600">Aucune promotion appliquée sur cette période.</p>
                )}

                {(pricingPreview.ancillaryFees ?? []).length > 0 && (pricingPreview.ancillaryTotalCents ?? 0) > 0 ? (
                  <div className="mt-4 rounded-xl border border-amber-100/90 bg-amber-50/50 px-3 py-2.5">
                    <div className="text-xs font-extrabold uppercase tracking-wide text-amber-900/90">Frais annexes</div>
                    <ul className="mt-2 space-y-1 text-sm text-slate-800">
                      {(pricingPreview.ancillaryFees ?? []).map((f) => (
                        <li key={f.id} className="flex justify-between gap-2">
                          <span>{f.label}</span>
                          <span className="shrink-0 font-semibold tabular-nums">+{centsAsEuroIntegerStr(f.priceCents)} €</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="mt-4 flex flex-wrap items-baseline justify-end gap-x-3 gap-y-1 border-t border-slate-200/80 pt-4">
                  {pricingPreview.priceOnRequest || pricingPreview.totalCents == null ? (
                    <div className="w-full text-right">
                      <div className="text-[12px] font-extrabold uppercase tracking-wide text-slate-500">Total estimé</div>
                      <div className="text-2xl font-extrabold text-slate-900">Tarif sur demande</div>
                    </div>
                  ) : (pricingPreview.ancillaryTotalCents ?? 0) > 0 ? (
                    <div className="w-full space-y-2 text-right">
                      <div className="flex flex-wrap items-baseline justify-end gap-x-3 gap-y-1">
                        {pricingPreview.totalBeforePromoCents != null &&
                        pricingPreview.totalCents < pricingPreview.totalBeforePromoCents ? (
                          <span className="text-lg font-semibold tabular-nums text-slate-400 line-through decoration-slate-400">
                            {centsAsEuroIntegerStr(pricingPreview.totalBeforePromoCents)} €
                          </span>
                        ) : null}
                        <div>
                          <div className="text-[12px] font-extrabold uppercase tracking-wide text-slate-500">Séjour (nuits)</div>
                          <div className="text-xl font-extrabold tabular-nums text-slate-900">
                            {centsAsEuroIntegerStr(pricingPreview.totalCents)} €
                          </div>
                        </div>
                      </div>
                      <div>
                        <div className="text-[12px] font-extrabold uppercase tracking-wide text-slate-500">Total avec frais annexes</div>
                        <div className="text-2xl font-extrabold tabular-nums text-slate-900">
                          {centsAsEuroIntegerStr(pricingPreview.grandTotalCents ?? pricingPreview.totalCents)} €
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      {pricingPreview.totalBeforePromoCents != null &&
                      pricingPreview.totalCents < pricingPreview.totalBeforePromoCents ? (
                        <span className="text-xl font-semibold tabular-nums text-slate-400 line-through decoration-slate-400">
                          {centsAsEuroIntegerStr(pricingPreview.totalBeforePromoCents)} €
                        </span>
                      ) : null}
                      <div className="text-right">
                        <div className="text-[12px] font-extrabold uppercase tracking-wide text-slate-500">Total estimé</div>
                        <div className="text-2xl font-extrabold tabular-nums text-slate-900">
                          {centsAsEuroIntegerStr(pricingPreview.totalCents)} €
                        </div>
                      </div>
                    </>
                  )}
                </div>
                <p className="mt-3 text-center text-[12px] leading-snug text-slate-500">
                  Estimation indicative (prix et promos actuels). Le propriétaire confirme le détail lors de l’échange.
                </p>
              </div>
            ) : null}

            {state.status === "authed" && state.me.role !== "CLIENT" ? (
              <div className="mt-4 rounded-2xl border border-sun-200 bg-sun-50 p-3 text-sm text-slate-800">Tu es connecté en admin.</div>
            ) : (
              <>
                {state.status !== "authed" && (
                  <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                    <div>
                      <label className="sdg-label">Nom</label>
                      <input className="sdg-input" value={guestName} onChange={(e) => setGuestName(e.target.value)} />
                    </div>
                    <div>
                      <label className="sdg-label">Email</label>
                      <input className="sdg-input" value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} type="email" />
                    </div>
                    <div>
                      <label className="sdg-label">Téléphone</label>
                      <input className="sdg-input" value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} />
                    </div>
                  </div>
                )}
                <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div>
                    <label className="sdg-label">Message (optionnel)</label>
                    <textarea className="sdg-input min-h-[100px]" value={notes} onChange={(e) => setNotes(e.target.value)} />
                  </div>
                  <div>
                    <label className="sdg-label">Infos équipement / besoins (optionnel)</label>
                    <textarea className="sdg-input min-h-[100px]" value={equipment} onChange={(e) => setEquipment(e.target.value)} />
                  </div>
                </div>
                {error && (
                  <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
                    {error}
                  </div>
                )}
                <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    className="sdg-btn-primary disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={submitting || Boolean(settings?.maintenanceMode)}
                    onClick={() => void submit()}
                  >
                    {settings?.maintenanceMode ? "Réservations suspendues" : "Envoyer la demande"}
                  </button>
                  <button type="button" className="sdg-btn-soft" onClick={cancelHomeCalendarSelection}>
                    Annuler
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        {ok && !select && (
          <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
            {ok}
          </div>
        )}
      </div>
    </>
  );
}

