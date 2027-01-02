import React from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { DateClickArg } from "@fullcalendar/interaction";

import { CatalogSearchBar } from "../components/CatalogSearchBar";
import type { PublicCalendarHandle } from "../components/PublicCalendar";
import { handleDayKey } from "../lib/calendarKeys";
import { PublicReviews } from "../components/PublicReviews";
import { PeekCarousel } from "../components/PeekCarousel";
import { RingCarousel } from "../components/RingCarousel";
import { api, mediaUrl, readApiError, type FromPrice, type PublicSettings, type StayCheck } from "../lib/api";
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
import { useLocale } from "../lib/locale";
import { euros as formatEuros } from "../lib/money";
import type { MessageKey, MessageVars } from "../lib/i18n";
import { isManagerRole } from "../lib/roles";

const PublicCalendar = React.lazy(() => import("../components/PublicCalendar"));
const EstablishmentsMap = React.lazy(() =>
  import("../components/EstablishmentsMap").then((mod) => ({ default: mod.EstablishmentsMap }))
);

type Translate = (key: MessageKey, vars?: MessageVars) => string;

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

type CardFacts = {
  surfaceM2?: number | null;
  maxGuests?: number | null;
  pmrAccessible?: boolean;
  equipments?: string[];
  tourismRegistrationNumber?: string | null;
  priceFrom?: FromPrice | null;
  monthlyChargesCents?: number;
  minNights?: number;
  stay?: StayCheck;
};

function catalogFacts(t: Translate, c: CardFacts): string {
  const parts = [
    c.surfaceM2 != null ? `${c.surfaceM2} m²` : null,
    c.maxGuests ? (c.maxGuests === 1 ? t("card.guest") : t("card.guests", { count: c.maxGuests })) : null,
    c.pmrAccessible ? t("card.pmr") : null,
    ...(c.equipments ?? []).slice(0, 3)
  ].filter((part): part is string => Boolean(part));
  return parts.join(" · ");
}

function catalogPriceLabel(t: Translate, locale: "fr" | "en", priceFrom: FromPrice | null | undefined): string {
  if (!priceFrom) return t("price.onRequest");
  const euros = formatEuros(priceFrom.amountCents, locale);
  if (priceFrom.period === "WEEK") return t("price.fromWeek", { euros });
  if (priceFrom.period === "NIGHT") return t("price.fromNight", { euros });
  return t("price.month", { euros });
}

function chargesLabel(t: Translate, locale: "fr" | "en", c: CardFacts): string | null {
  if (c.priceFrom?.period !== "MONTH" || c.monthlyChargesCents == null) return null;
  return c.monthlyChargesCents > 0 ? t("price.charges", { euros: formatEuros(c.monthlyChargesCents, locale) }) : t("price.noCharges");
}

function stayLabel(t: Translate, locale: "fr" | "en", c: CardFacts): string | null {
  if (!c.stay) return null;
  if (c.stay.reason) return t(`stay.${c.stay.reason}`, { count: c.minNights ?? 1 });
  return c.stay.totalCents == null ? null : t("stay.total", { euros: formatEuros(c.stay.totalCents, locale), count: c.stay.nights });
}

function bookingRequestError(t: Translate, code: unknown): string {
  if (code === "ACCOUNT_EXISTS_LOGIN_REQUIRED") return t("booking.error.account");
  if (code === "RATE_LIMITED") return t("booking.error.rate");
  if (code === "EMAIL_CODE_INVALID") return t("booking.error.code");
  if (code === "MAIL_DISABLED" || code === "MAIL_SEND_FAILED") return t("booking.error.mail");
  if (code === "CAPACITY_EXCEEDED") return t("booking.error.capacity");
  if (code === "DATES_UNAVAILABLE") return t("booking.error.unavailable");
  if (code === "PAST_DATES") return t("booking.error.past");
  if (code === "MIN_NIGHTS") return t("booking.error.minNights");
  if (code === "MAINTENANCE_MODE") return t("booking.error.maintenance");
  if (code === "ARRIVAL_NOT_ALLOWED") return t("booking.error.arrival");
  if (code === "DEPARTURE_NOT_ALLOWED") return t("booking.error.departure");
  if (code === "MONTHLY_NO_SEASONAL_BOOKING") return t("booking.error.monthly");
  if (code === "BOOKING_EXPIRED") return t("booking.error.expired");
  return t("booking.error.send");
}

export function HomePage() {
  const { state, refresh } = useAuth();
  const { locale, t } = useLocale();
  const centsAsEuroStr = (cents: number) => formatEuros(cents, locale);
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
          return "";
        })()
      : null;

  const [wide, setWide] = React.useState<boolean>(() => (typeof window !== "undefined" ? window.matchMedia("(min-width: 768px)").matches : false));
  const [bookingOpen, setBookingOpen] = React.useState(false);
  const calRef = React.useRef<PublicCalendarHandle | null>(null);
  const demandeRef = React.useRef<HTMLDivElement>(null);
  const [settings, setSettings] = React.useState<PublicSettings | null>(null);
  const storedHeroPoints = locale === "en" ? settings?.heroPointsEn : settings?.heroPoints;
  const heroPoints = String(storedHeroPoints?.trim() ? storedHeroPoints : t("home.heroDefault"))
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
  const [codeSentTo, setCodeSentTo] = React.useState("");
  const [emailCode, setEmailCode] = React.useState("");
  const awaitingCode = codeSentTo !== "" && codeSentTo === guestEmail.trim();
  const [guestPhone, setGuestPhone] = React.useState("");
  const [guestCount, setGuestCount] = React.useState("2");
  const [capacityOverflowRequested, setCapacityOverflowRequested] = React.useState(false);
  const [listingReportReason, setListingReportReason] = React.useState("");
  const [listingReportNotice, setListingReportNotice] = React.useState<string | null>(null);
  const [monthlyLoaded, setMonthlyLoaded] = React.useState(false);
  const [monthlyCatalog, setMonthlyCatalog] = React.useState<typeof catalog>([]);
  const [lodgingFacts, setLodgingFacts] = React.useState<CardFacts & {
    name: string;
    distanceThermesKm?: number | null;
    depositCents?: number | null;
    depositReturnDays?: number | null;
    pmrAccessible?: boolean;
    petsAllowed?: boolean | null;
    smokingAllowed?: boolean | null;
    partiesAllowed?: boolean | null;
    cancellationPolicy?: string;
    checkInTime?: string | null;
    checkOutTime?: string | null;
    slug?: string;
    reviewsTotal?: number;
    reviews?: Array<{ rating: number; body: string; ownerReply: string | null }>;
  } | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [ok, setOk] = React.useState<string | null>(null);
  const [pricingPreview, setPricingPreview] = React.useState<Awaited<ReturnType<typeof api.publicBookingPricingPreview>> | null>(null);
  const [pricingPreviewLoading, setPricingPreviewLoading] = React.useState(false);
  const [pricingPreviewError, setPricingPreviewError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  /** undefined : visite pas encore lue. null : accueil anonyme, choix du logement. */
  const [visitId, setVisitId] = React.useState<string | null | undefined>(undefined);
  const [catalog, setCatalog] = React.useState<
    Array<CardFacts & {
      id: string;
      slug: string;
      name: string;
      rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
      summary: string;
      summaryEn?: string;
      descriptionEn?: string;
      city: string;
      distanceThermesKm: number | null;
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
  const [lodgingKind, setLodgingKind] = React.useState<"FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY" | null>(null);
  const [frenchDescriptionNotice, setFrenchDescriptionNotice] = React.useState(false);
  const [frenchCancellationNotice, setFrenchCancellationNotice] = React.useState(false);
  const lodgingReady = typeof visitId === "string";

  React.useEffect(() => {
    setCatalogSearch(readCatalogSearchPreferringUrl(searchParams));
  }, [searchParams]);

  React.useEffect(() => {
    if (slug) return;
    if ([...searchParams.keys()].length > 0) return;
    const stored = readCatalogSearchPreferringUrl(searchParams);
    if (!hasCatalogSearch(stored)) return;
    navigate(`/${catalogSearchQuery(stored)}${location.hash}`, { replace: true });
  }, [slug, searchParams, navigate, location.hash]);

  React.useEffect(() => {
    if (state.status === "loading") return;
    if (!slug) {
      setLodgingMissing(false);
      setLodgingDescription("");
      setLodgingKind(null);
      setFrenchDescriptionNotice(false);
      setFrenchCancellationNotice(false);
      setLodgingFacts(null);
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
    setCalNotice(null);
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
        const english = locale === "en";
        const englishDescription = lodging.descriptionEn?.trim() ?? "";
        setLodgingKind(lodging.rentalKind);
        setFrenchDescriptionNotice(english && !englishDescription);
        setLodgingDescription(english ? englishDescription : lodging.description);
        const englishCancellation = lodging.cancellationPolicyEn?.trim() ?? "";
        setFrenchCancellationNotice(english && !englishCancellation && Boolean(lodging.cancellationPolicy?.trim()));
        const cancellation =
          english && englishCancellation
            ? englishCancellation
            : english
              ? ""
              : lodging.cancellationPolicy;
        if (lodging.maxGuests) setGuestCount((n) => (Number(n) > lodging.maxGuests! ? String(lodging.maxGuests) : n));
        setLodgingFacts({
          name: lodging.name,
          surfaceM2: lodging.surfaceM2,
          tourismRegistrationNumber: lodging.tourismRegistrationNumber,
          priceFrom: lodging.priceFrom,
          monthlyChargesCents: lodging.monthlyChargesCents,
          minNights: lodging.minNights,
          maxGuests: lodging.maxGuests,
          distanceThermesKm: lodging.distanceThermesKm,
          depositCents: lodging.depositCents,
          depositReturnDays: lodging.depositReturnDays,
          pmrAccessible: lodging.pmrAccessible,
          petsAllowed: lodging.petsAllowed,
          smokingAllowed: lodging.smokingAllowed,
          partiesAllowed: lodging.partiesAllowed,
          cancellationPolicy: cancellation,
          checkInTime: lodging.checkInTime,
          checkOutTime: lodging.checkOutTime,
          slug: lodging.slug,
          reviewsTotal: lodging.reviewsTotal,
          reviews: lodging.reviews
        });
        setVisitId(lodging.id);
        const description = lodging.summary || lodging.description || t("lodging.metaFallback", { name: lodging.name });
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
            title: t("home.missingMetaTitle"),
            description: t("home.missingText"),
            canonical: lodgingCanonical(slug)
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [state.status, slug, isManager, locale, t]);

  React.useEffect(() => {
    const hash = location.hash.replace(/^#/, "");
    if (hash !== "comment-ca-marche" && hash !== "sdg-catalog" && hash !== "sdg-carte" && hash !== "sdg-monthly-title") return;
    if (visitId !== null) return;
    const node = document.getElementById(hash);
    if (!node) return;
    const timer = window.setTimeout(() => node.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    return () => window.clearTimeout(timer);
  }, [location.hash, visitId, catalog.length, monthlyCatalog.length, monthlyLoaded]);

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
      .publicEstablishments({ place: catalogSearch.place, arrival: catalogSearch.arrival, departure: catalogSearch.departure, travelers: catalogSearch.travelers, pmr: catalogSearch.pmr ? "1" : undefined, nearThermes: catalogSearch.nearThermes ? "1" : undefined })
      .then((rows) => {
        setCatalog(rows);
        setCatalogError(null);
      })
      .catch(() => setCatalogError(t("home.catalogError")));
  }, [slug, visitId, catalogSearch, t]);

  React.useEffect(() => {
    if (slug || visitId !== null) return;
    void api
      .publicMonthlyEstablishments()
      .then((rows) => setMonthlyCatalog(rows))
      .catch(() => setMonthlyCatalog([]))
      .finally(() => setMonthlyLoaded(true));
  }, [slug, visitId]);

  const chooseLodging = (id: string) => {
    const lodging = catalog.find((row) => row.id === id) ?? monthlyCatalog.find((row) => row.id === id);
    if (!lodging?.slug) {
      setCatalogError(t("home.lodgingGone"));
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
      const p = await api.publicPortfolio();
      if (cancelled) return;
      setPortfolio(p);
      if (lodgingKind === "UNFURNISHED_MONTHLY") {
        setCal(null);
        setStayPromos([]);
        return;
      }
      const c = await api.publicCalendar();
      if (cancelled) return;
      setCal(c);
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
  }, [lodgingReady, visitId, lodgingKind]);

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
          setPricingPreviewError(t("booking.priceFail"));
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
  }, [select, t]);

  React.useEffect(() => {
    if (!lodgingReady) return;
    if (!catalogSearch.arrival || !catalogSearch.departure) return;
    setSelect({ start: catalogSearch.arrival, end: catalogSearch.departure });
    if (catalogSearch.travelers) {
      setGuestCount(catalogSearch.travelers);
    }
  }, [lodgingReady, catalogSearch.arrival, catalogSearch.departure, catalogSearch.travelers, t]);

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
  const [calNotice, setCalNotice] = React.useState<{ kind: "error" | "info"; key: MessageKey } | null>(null);
  const onDateClick = (arg: Pick<DateClickArg, "dateStr" | "date">) => {
    if (!arg.dateStr) return;
    setOk(null);
    setError(null);
    setCalNotice(null);

    const dayKey = arg.dateStr.slice(0, 10);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const clicked = new Date(arg.date);
    clicked.setHours(0, 0, 0, 0);
    if (clicked < today) {
      setCalNotice({ kind: "error", key: "cal.past" });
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
        setCalNotice({ kind: "error", key: "cal.blocked" });
        return;
      }
      if (bookingStatusByDay.has(dayKey)) {
        setCalNotice({ kind: "error", key: "cal.taken" });
        return;
      }
      if (!nightHasListedPrice(dayKey)) {
        setCalNotice({ kind: "error", key: "cal.needPricedArrival" });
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
      setCalNotice({ kind: "error", key: "cal.departureAfter" });
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    const firstBad = firstUnavailableNightFromArrivalYmd(startKeyFinal);
    if (firstBad != null && !(firstBad > startKeyFinal)) {
      setCalNotice({ kind: "error", key: "cal.firstNight" });
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    let checkoutYmd = rawCheckoutYmd;
    if (firstBad != null && rawCheckoutYmd > firstBad) {
      checkoutYmd = firstBad;
      setCalNotice({ kind: "info", key: "cal.adjusted" });
    }

    const arrivalOk =
      !arrivalForbiddenByDay.has(startKeyFinal) &&
      !arrivalForbiddenByDay.has(dbNightYmd(`${startKeyFinal}T12:00:00.000Z`));

    if (!arrivalOk) {
      setCalNotice({ kind: "error", key: "cal.arrivalBlocked" });
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    while (checkoutYmd > startKeyFinal && departureForbiddenForCheckoutYmd(checkoutYmd)) {
      checkoutYmd = addWallDaysYmd(checkoutYmd, -1);
    }
    if (!(checkoutYmd > startKeyFinal)) {
      setCalNotice({ kind: "error", key: "cal.noEnd" });
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    const lastNightKey = addWallDaysYmd(checkoutYmd, -1);
    const tariffNights = eachNightInclusive(startKeyFinal, lastNightKey);
    if (tariffNights.some((k) => blockedByDay.has(k) || bookingStatusByDay.has(k))) {
      setCalNotice({ kind: "error", key: "cal.overlap" });
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }
    if (!tariffNights.every((k) => nightHasListedPrice(k))) {
      setCalNotice({ kind: "error", key: "cal.needPrices" });
      setClickStart(null);
      setSelect(null);
      calRef.current?.getApi()?.unselect();
      return;
    }

    if (departureForbiddenForCheckoutYmd(checkoutYmd)) {
      setCalNotice({ kind: "error", key: "cal.departureBlocked" });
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

  const submit = async (resendCode = false) => {
    if (!select) return;
    setCalNotice(null);
    const bookedNights = eachNightBetween(select.start, select.end);
    if (bookedNights.some((k) => blockedByDay.has(k) || bookingStatusByDay.has(k))) {
      setError(t("cal.overlap"));
      return;
    }
    if (bookedNights.length === 0 || !bookedNights.every((k) => nightHasListedPrice(k))) {
      setError(t("cal.needPricesOnly"));
      return;
    }
    if (settings?.maintenanceMode) {
      setError(t("cal.maintenance"));
      return;
    }
    const minNights = Number(settings?.minNights ?? 1);
    if (Number.isFinite(minNights) && bookedNights.length < minNights) {
      setError(
        minNights <= 1 ? t("cal.minNightsShort") : t("cal.minNightsCount", { count: minNights })
      );
      return;
    }
    const isClientAuthed = state.status === "authed" && state.me.role === "CLIENT";
    if (!isClientAuthed) {
      if (!guestName.trim() || !guestEmail.trim() || !guestPhone.trim()) {
        setError(t("booking.needIdentity"));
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
          equipment: equipment || undefined,
          guestCount: Number(guestCount) || undefined,
          capacityOverflowRequested,
          locale
        });
        setOk(t("booking.sentClient"));
      } else {
        const withCode = awaitingCode && !resendCode;
        if (withCode && !/^\d{6}$/.test(emailCode.trim())) {
          setError(t("booking.error.code"));
          return;
        }
        const sent = await api.publicBookingRequest({
          verificationCode: withCode ? emailCode.trim() : undefined,
          startDate: select.start,
          endDate: select.end,
          name: guestName.trim(),
          email: guestEmail.trim(),
          phone: guestPhone.trim(),
          notes: notes || undefined,
          equipment: equipment || undefined,
          guestCount: Number(guestCount) || undefined,
          capacityOverflowRequested,
          locale
        });
        setEmailCode("");
        if (sent.verificationRequired) {
          setCodeSentTo(guestEmail.trim());
          return;
        }
        setCodeSentTo("");
        setOk(t("booking.sentGuest"));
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
        setError(t("booking.invalid"));
      } else {
        setError(bookingRequestError(t, parsed.code));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const cancelHomeCalendarSelection = React.useCallback(() => {
    setCalNotice(null);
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
    return <div className="sdg-container py-16 text-sm font-semibold text-slate-700">{t("loading")}</div>;
  }

  if (lodgingMissing) {
    return (
      <div className="sdg-container py-16">
        <h1 className="text-2xl font-extrabold text-slate-900">{t("home.missingTitle")}</h1>
        <p className="mt-2 text-sm text-slate-600">{t("home.missingText")}</p>
        <button type="button" className="sdg-btn-primary mt-4" onClick={() => navigate("/")}>
          {t("home.seeLodgings")}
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
                {t("home.badge")}
                <span aria-hidden>→</span>
              </button>
              <h1 id="sdg-catalog-hero-title" className="sdg-photo-hero__title">
                <span>{t("home.hero1")}</span>{" "}
                <span>{t("home.hero2")}</span>{" "}
                <em>{t("home.hero3")}</em>
              </h1>
              <p className="sdg-photo-hero__lead">
                {t("home.lead")}
              </p>
              <ul className="sdg-photo-hero__points">
                <li>
                  <strong>{t("home.point1Title")}</strong>
                  <span>{t("home.point1Text")}</span>
                </li>
                <li>
                  <strong>{t("home.point2Title")}</strong>
                  <span>{t("home.point2Text")}</span>
                </li>
                <li>
                  <strong>{t("home.point3Title")}</strong>
                  <span>{t("home.point3Text")}</span>
                </li>
              </ul>
              <div className="sdg-photo-hero__actions">
                <button
                  type="button"
                  className="sdg-photo-hero__find"
                  onClick={() => document.getElementById("sdg-catalog")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  {t("home.find")}
                </button>
                <button type="button" className="sdg-photo-hero__offer" onClick={proposeLodging}>
                  {t("nav.propose")}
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
                <h2>{t("home.tenantTitle")}</h2>
                <p>{t("home.tenantText")}</p>
                <button
                  type="button"
                  className="sdg-path-card__btn"
                  onClick={() => document.getElementById("sdg-catalog")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                >
                  {t("home.find")}
                </button>
              </div>
              <img src="/path-tenant.jpg" alt="" />
            </article>
            <article className="sdg-path-card sdg-path-card--owner">
              <div className="sdg-path-card__copy">
                <h2>{t("home.ownerTitle")}</h2>
                <p>{t("home.ownerText")}</p>
                <button type="button" className="sdg-path-card__btn" onClick={proposeLodging}>
                  {t("nav.propose")}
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
              <h2 id="sdg-explore-title">{t("home.exploreTitle")}</h2>
              <p>{t("home.exploreText")}</p>
              <button
                type="button"
                className="sdg-explore__btn"
                onClick={() => document.getElementById("sdg-carte-map")?.scrollIntoView({ behavior: "smooth", block: "start" })}
              >
                {t("home.seeMap")}
              </button>
            </div>
          </section>
          <div id="sdg-carte-map" className="mt-2">
            <React.Suspense fallback={<div className="p-4 text-sm">{t("loading")}</div>}>
            <EstablishmentsMap
              establishments={catalog}
              choosingId={choosingId}
              actionLabel={t("home.seeLodging")}
              onSelect={(id) => chooseLodging(id)}
            />
            </React.Suspense>
          </div>
          <div className="sdg-catalog-heading-row">
            <h2 id="sdg-catalog" className="sdg-catalog-heading">
              {t("home.featured")}
            </h2>
            <button
              type="button"
              className="sdg-catalog-heading-link"
              onClick={() => document.getElementById("sdg-catalog")?.scrollIntoView({ behavior: "smooth", block: "start" })}
            >
              {t("home.seeAll")}
            </button>
          </div>
          {catalogSearchSummary(catalogSearch, locale) ? (
            <p className="sdg-catalog-search-summary">{catalogSearchSummary(catalogSearch, locale)}</p>
          ) : null}
          {hasCatalogSearch(catalogSearch) ? (
            <p className="mt-2 text-sm font-semibold text-slate-700">
              {catalog.length > 1 ? t("home.matchMany", { count: catalog.length }) : t("home.matchOne", { count: catalog.length })}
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
                    <p className="sdg-listing-card__price">{catalogPriceLabel(t, locale, lodging.priceFrom)}</p>
                  </div>
                  {lodging.city ? <p className="sdg-listing-card__city">{lodging.city}</p> : null}
                  {lodging.distanceThermesKm != null ? (
                    <p className="sdg-listing-card__city">{t("lodging.distanceThermes", { km: lodging.distanceThermesKm })}</p>
                  ) : null}
                  <p className="sdg-listing-card__kind">
                    {lodging.rentalKind === "UNFURNISHED_MONTHLY" ? t("home.monthlyKind") : t("home.furnishedKind")}
                  </p>
                  {(() => {
                    const englishSummary = lodging.summaryEn?.trim() || lodging.descriptionEn?.trim() || "";
                    if (locale === "en") {
                      if (englishSummary) return <p className="sdg-listing-card__summary">{englishSummary}</p>;
                      if (lodging.summary) return <p className="sdg-listing-card__summary">{t("lodging.frenchOnly")}</p>;
                      return null;
                    }
                    return lodging.summary ? <p className="sdg-listing-card__summary">{lodging.summary}</p> : null;
                  })()}
                  {catalogFacts(t, lodging) ? <p className="sdg-listing-card__facts">{catalogFacts(t, lodging)}</p> : null}
                  {lodging.tourismRegistrationNumber ? <p className="sdg-listing-card__city">{t("card.registration", { value: lodging.tourismRegistrationNumber })}</p> : null}
                  {stayLabel(t, locale, lodging) ? (
                    <p className={`mt-2 text-sm font-semibold ${lodging.stay?.bookable ? "text-emerald-800" : "text-amber-900"}`}>{stayLabel(t, locale, lodging)}</p>
                  ) : null}
                  <button
                    type="button"
                    className="sdg-btn-primary mt-4"
                    disabled={choosingId === lodging.id}
                    onClick={() => chooseLodging(lodging.id)}
                  >
                    {choosingId === lodging.id ? t("home.opening") : t("home.seeLodging")}
                  </button>
                </div>
              </article>
            ))}
            <article className="sdg-owner-cta">
              <p className="sdg-owner-cta__kicker">{t("home.ownerKicker")}</p>
              <h3 className="sdg-owner-cta__title">{t("home.ownerCtaTitle")}</h3>
              <p className="sdg-owner-cta__text">{t("home.ownerCtaText")}</p>
              <button type="button" className="sdg-owner-cta__btn" onClick={proposeLodging}>
                {t("home.deposit")}
              </button>
            </article>
          </div>
          {monthlyCatalog.length > 0 ? (
            <section className="mt-10" aria-labelledby="sdg-monthly-title">
              <h2 id="sdg-monthly-title" className="sdg-catalog-heading">
                {t("home.monthlyTitle")}
              </h2>
              <p className="mt-2 text-sm text-slate-600">{t("home.monthlyLead")}</p>
              <div className="sdg-catalog-grid mt-4">
                {monthlyCatalog.map((lodging) => (
                  <article key={lodging.id} className="sdg-listing-card">
                    {lodging.coverUrl ? (
                      <div className="sdg-listing-card__media">
                        <img src={mediaUrl(lodging.coverUrl)} alt="" loading="lazy" onError={(event) => { event.currentTarget.style.display = "none"; }} />
                      </div>
                    ) : null}
                    <div className="sdg-listing-card__body">
                      <h3 className="sdg-listing-card__title">{lodging.name}</h3>
                      <p className="sdg-listing-card__price">{catalogPriceLabel(t, locale, lodging.priceFrom)}</p>
                      {chargesLabel(t, locale, lodging) ? <p className="sdg-listing-card__city">{chargesLabel(t, locale, lodging)}</p> : null}
                      {lodging.city ? <p className="sdg-listing-card__city">{lodging.city}</p> : null}
                      <p className="sdg-listing-card__kind">{t("home.monthlyKind")}</p>
                      {locale === "en" ? (
                        lodging.summaryEn?.trim() || lodging.summary ? <p className="sdg-listing-card__summary">{lodging.summaryEn?.trim() || t("lodging.frenchOnly")}</p> : null
                      ) : lodging.summary ? <p className="sdg-listing-card__summary">{lodging.summary}</p> : null}
                      {catalogFacts(t, lodging) ? <p className="sdg-listing-card__facts">{catalogFacts(t, lodging)}</p> : null}
                      <button type="button" className="sdg-btn-primary mt-4" onClick={() => chooseLodging(lodging.id)}>
                        {t("home.seeLodging")}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ) : monthlyLoaded && location.hash === "#sdg-monthly-title" ? (
            <section className="mt-10" aria-labelledby="sdg-monthly-title">
              <h2 id="sdg-monthly-title" className="sdg-catalog-heading">
                {t("home.monthlyTitle")}
              </h2>
              <p className="mt-2 text-sm text-slate-600">{t("home.monthlyEmpty")}</p>
            </section>
          ) : null}
          {catalog.length === 0 && !catalogError ? (
            <div className="mt-6">
              <p className="text-sm text-slate-600">
                {hasCatalogSearch(catalogSearch) ? t("home.noMatch") : t("home.none")}
              </p>
              {hasCatalogSearch(catalogSearch) ? (
                <button
                  type="button"
                  className="sdg-btn-soft mt-3"
                  onClick={() => {
                    const empty = { place: "", arrival: "", departure: "", travelers: "", pmr: false, nearThermes: false };
                    saveCatalogSearch(empty);
                    setCatalogSearch(empty);
                    navigate("/");
                  }}
                >
                  {t("home.resetSearch")}
                </button>
              ) : null}
            </div>
          ) : null}
          <section className="sdg-trust" aria-labelledby="sdg-trust-title">
            <h2 id="sdg-trust-title">{t("home.trustTitle")}</h2>
            <ul>
              <li>{t("home.trust1")}</li>
              <li>{t("home.trust2")}</li>
              <li>{t("home.trust3")}</li>
            </ul>
            <p className="sdg-trust__slogan">{t("home.trustSlogan")}</p>
          </section>
          <section id="comment-ca-marche" className="sdg-how" aria-labelledby="sdg-how-title">
            <h2 id="sdg-how-title" className="sdg-how__title">
              {t("home.howTitle")}
            </h2>
            <ol className="sdg-how__list">
              <li>
                <span>1</span>
                <h3>{t("home.how1Title")}</h3>
                <p>{t("home.how1Text")}</p>
              </li>
              <li>
                <span>2</span>
                <h3>{t("home.how2Title")}</h3>
                <p>{t("home.how2Text")}</p>
              </li>
              <li>
                <span>3</span>
                <h3>{t("home.how3Title")}</h3>
                <p>{t("home.how3Text")}</p>
              </li>
            </ol>
          </section>
          {state.status !== "authed" ? (
            <section className="sdg-join" aria-labelledby="sdg-join-title">
              <div>
                <h2 id="sdg-join-title">{t("home.joinTitle")}</h2>
                <p>{t("home.joinText")}</p>
              </div>
              <button type="button" className="sdg-join__btn" onClick={() => navigate("/inscription")}>
                {t("nav.createAccount")}
              </button>
            </section>
          ) : null}
        </div>
      </>
    );
  }

  const seasonal = lodgingKind !== "UNFURNISHED_MONTHLY";
  const unset = t("lodging.unset");
  const minStay = Number(settings?.minNights ?? lodgingFacts?.minNights ?? 1);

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
              {t("booking.processing")}
            </p>
          </div>
        </div>
      ) : null}
      <div className="sdg-container pt-10 pb-6">
        <div className="sdg-lodging-hero">
          <img src="/devi.svg" alt={t("lodging.mascot")} className="sdg-lodging-hero__mark" />
          {settings?.city?.trim() ? <p className="sdg-lodging-hero__city">{settings.city.trim()}</p> : null}
          <h1 className="sdg-catalog-hero__title">{lodgingFacts?.name ?? settings?.studioName}</h1>
          <button type="button" className="sdg-btn-soft mt-3" onClick={() => void showAllLodgings()}>
            {t("lodging.all")}
          </button>
        </div>
        {frenchDescriptionNotice ? (
          <p className="mt-4 max-w-3xl text-sm font-semibold text-slate-800">{t("lodging.frenchOnly")}</p>
        ) : null}
        {frenchCancellationNotice ? (
          <p className="mt-2 max-w-3xl text-sm font-semibold text-slate-800">{t("lodging.cancelFrenchOnly")}</p>
        ) : null}
        {lodgingDescription.trim() ? (
          <p className="mt-4 max-w-3xl text-sm leading-relaxed text-slate-700">{lodgingDescription.trim()}</p>
        ) : null}
        {lodgingKind === "UNFURNISHED_MONTHLY" ? (
          <p className="mt-3 max-w-3xl text-sm text-slate-700">{t("lodging.monthlyNotice")}</p>
        ) : null}
        {lodgingFacts ? (
          <div className="mt-4 max-w-3xl space-y-1 text-sm text-slate-700">
            <p className="text-base font-extrabold text-slate-900">{catalogPriceLabel(t, locale, lodgingFacts.priceFrom)}</p>
            {chargesLabel(t, locale, lodgingFacts) ? <p>{chargesLabel(t, locale, lodgingFacts)}</p> : null}
            {lodgingFacts.surfaceM2 != null ? <p>{t("lodging.surface", { value: lodgingFacts.surfaceM2 })}</p> : null}
            {lodgingFacts.maxGuests ? (
              <p>{t("lodging.capacity", { count: lodgingFacts.maxGuests })}</p>
            ) : seasonal ? <p>{t("lodging.capacityUnset")}</p> : null}
            {lodgingFacts.distanceThermesKm != null ? <p>{t("lodging.distanceThermes", { km: lodgingFacts.distanceThermesKm })}</p> : null}
            <p>{t(lodgingFacts.pmrAccessible ? "lodging.pmr" : "lodging.noPmr")}</p>
            {seasonal ? (
              <>
                <p>{t("lodging.pets", { value: lodgingFacts.petsAllowed == null ? unset : t(lodgingFacts.petsAllowed ? "lodging.accepted" : "lodging.notAccepted") })}</p>
                <p>{t("lodging.smoking", { value: lodgingFacts.smokingAllowed == null ? unset : t(lodgingFacts.smokingAllowed ? "lodging.allowed" : "lodging.notAllowed") })}</p>
                <p>{t("lodging.parties", { value: lodgingFacts.partiesAllowed == null ? unset : t(lodgingFacts.partiesAllowed ? "lodging.partiesAllowed" : "lodging.partiesNot") })}</p>
                <p>{t("lodging.checkIn", { time: lodgingFacts.checkInTime || unset })}</p>
                <p>{t("lodging.checkOut", { time: lodgingFacts.checkOutTime || unset })}</p>
                <p>{minStay > 1 ? t("lodging.minNights", { count: minStay }) : t("lodging.minNightOne")}</p>
                <p>
                  {lodgingFacts.depositCents ? t("lodging.deposit", { euros: centsAsEuroStr(lodgingFacts.depositCents) }) : t("booking.noDeposit")}
                  {lodgingFacts.depositCents && lodgingFacts.depositReturnDays != null ? ` ${t("booking.depositReturn", { count: lodgingFacts.depositReturnDays })}` : ""}
                </p>
                {frenchCancellationNotice ? null : <p>{t("lodging.cancel", { text: lodgingFacts.cancellationPolicy?.trim() || unset })}</p>}
                <p>{t("lodging.registration", { value: lodgingFacts.tourismRegistrationNumber?.trim() || unset })}</p>
              </>
            ) : null}
            <PublicReviews
              key={lodgingFacts.slug}
              slug={lodgingFacts.slug ?? ""}
              initial={lodgingFacts.reviews ?? []}
              total={lodgingFacts.reviewsTotal ?? 0}
            />
            {typeof visitId === "string" ? (
              <div className="mt-3">
                <label htmlFor="f-homepage-1397" className="sdg-label">{t("lodging.report")}</label>
                <textarea id="f-homepage-1397"
                  className="sdg-input mt-1"
                  value={listingReportReason}
                  onChange={(e) => setListingReportReason(e.target.value)}
                  placeholder={t("lodging.reportPlaceholder")}
                />
                <button
                  type="button"
                  className="sdg-btn-soft mt-2"
                  disabled={!listingReportReason.trim()}
                  onClick={() =>
                    void api
                      .reportListing(visitId, listingReportReason.trim())
                      .then(() => {
                        setListingReportNotice(t("lodging.reportSent"));
                        setListingReportReason("");
                      })
                      .catch(() => setListingReportNotice(t("lodging.reportFail")))
                  }
                >
                  {t("lodging.reportSubmit")}
                </button>
                {listingReportNotice ? <p className="mt-2 text-sm text-slate-700">{listingReportNotice}</p> : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {greetFirstName ? (
          <p className="mt-2 text-base font-semibold tracking-tight text-water-900 md:text-lg">
            {t("nav.helloName", { name: greetFirstName })}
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
            {t("lodging.maintenance")}
          </div>
        ) : null}
        {stayPromos.length > 0 ? (
          <div className="sdg-card mt-6 border-emerald-200/70 bg-gradient-to-br from-emerald-50/90 via-white to-sun-50/40 p-4 md:p-5">
            <div className="sdg-promo-hero-title px-1">{t("lodging.promoTitle")}</div>
            <ul className="mt-4 space-y-2">
              {stayPromos.map((rule) => {
                const from = formatDdMmYyyyUtc(rule.validFrom);
                const to = formatDdMmYyyyUtc(rule.validToInclusive);
                const n = rule.minStayNights;
                const nuitLabel = n <= 1 ? t("lodging.nightOne") : t("lodging.nightsMin", { count: n });
                return (
                  <li
                    key={rule.id}
                    className="rounded-2xl border border-emerald-100/90 bg-white/70 px-3 py-2.5 text-sm text-slate-900 shadow-sm backdrop-blur-sm md:px-4 md:py-3"
                  >
                    <span className="font-semibold text-emerald-950">
                      {t("lodging.promoRange", { from, to })}
                    </span>
                    <span className="text-slate-800">
                      {" "}
                      · {t("lodging.promoOff", { percent: rule.promoPercent })}
                      {rule.label?.trim() ? <> — {rule.label.trim()}</> : null} · {nuitLabel}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="sdg-promo-reduction-hint">
              {t("lodging.promoHint")}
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
                alt: m.title?.trim() || t("lodging.photoAlt", { n: i + 1 }),
                type: m.type
              }))}
            />
          </div>
        </div>

      </div>

      {lodgingKind === "UNFURNISHED_MONTHLY" ? null : (
      <div className="sdg-container pb-10">
        <div className="sdg-card sdg-home-calendar p-3 md:p-5">
          <button
            type="button"
            className="flex w-full items-center justify-between gap-3 text-left"
            aria-expanded={bookingOpen}
            onClick={() => setBookingOpen((open) => !open)}
          >
            <span className="text-sm font-extrabold tracking-tight text-slate-900">{t("lodging.book")}</span>
            <span aria-hidden className="text-[3.375rem] leading-none text-slate-500">
              {bookingOpen ? "−" : "+"}
            </span>
          </button>
          {bookingOpen ? (
          <>
          <div className="mb-4 mt-4 border-b border-slate-200/80 pb-4">
            <p className="text-center text-sm font-semibold text-slate-700 md:text-left">
              {t("lodging.pickDates")}
            </p>
            <p className="mt-1.5 text-center text-sm font-semibold text-rose-700 md:text-left">
              {t("lodging.pinkDays")}
            </p>
            <div className="mt-1 text-sm text-slate-600">
              <span className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-1 text-xs text-slate-600 md:justify-start">
                <span className="inline-flex items-center gap-1.5">
                  <NoEntryIcon title={t("lodging.noArrivalTitle")} className="text-sky-700" /> {t("lodging.noArrival")}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <NoEntryIcon title={t("lodging.noDepartureTitle")} className="text-rose-700" /> {t("lodging.noDeparture")}
                </span>
              </span>
            </div>
          </div>
          {calNotice ? (
            <div
              role={calNotice.kind === "error" ? "alert" : "status"}
              className={`sticky top-20 z-[500] mb-3 rounded-2xl border p-3 text-sm font-semibold ${
                calNotice.kind === "error"
                  ? "border-rose-200 bg-rose-50 text-rose-900"
                  : "border-amber-200 bg-amber-50 text-amber-900"
              }`}
            >
              {t(calNotice.key)}
            </div>
          ) : null}
          <React.Suspense fallback={<div className="p-4 text-sm">{t("loading")}</div>}>
          <PublicCalendar
            ref={calRef}
            initialView={wide ? "multiMonthTwoMonth" : "dayGridMonth"}
            views={{
              multiMonthTwoMonth: { type: "multiMonth", duration: { months: 2 } }
            }}
            multiMonthMaxColumns={wide ? 2 : 1}
            multiMonthMinWidth={320}
            locale={locale}
            buttonHints={{ prev: t("cal.prev"), next: t("cal.next") }}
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
                <div
                  className="sdg-cal-day flex min-h-[40px] w-full flex-col items-end gap-0.5"
                  role="button"
                  tabIndex={0}
                  data-cal-day={cellYmd}
                  aria-label={[
                    arg.date.toLocaleDateString(locale === "en" ? "en-GB" : "fr-FR", { dateStyle: "full" }),
                    typeof priceCents === "number" ? `${centsAsEuroStr(priceCents)} €` : isCheckoutBoundary ? "" : t("cal.dayUnavailable"),
                    isCheckoutBoundary ? t("lodging.checkoutOk") : "",
                    showNoArrivalIcon ? t("lodging.noArrivalDay") : "",
                    showNoDepartureIcon ? t("lodging.noDepartureDay") : "",
                    showArrival ? t("lodging.arrivalMark") : "",
                    showDeparture ? t("lodging.departureMark") : ""
                  ].filter(Boolean).join(", ")}
                  onKeyDown={(e) => {
                    if (handleDayKey(e, e.currentTarget)) onDateClick({ dateStr: cellYmd, date: arg.date });
                  }}
                >
                  <div className="flex w-full items-start justify-between gap-1">
                    <div className="text-xs font-extrabold text-slate-900">{arg.dayNumberText}</div>
                    {(showNoArrivalIcon || showNoDepartureIcon) && (
                      <div className="flex shrink-0 items-center gap-0.5">
                        {showNoArrivalIcon ? (
                          <NoEntryIcon title={t("lodging.noArrivalDay")} className="text-sky-700" />
                        ) : null}
                        {showNoDepartureIcon ? (
                          <NoEntryIcon title={t("lodging.noDepartureDay")} className="text-rose-700" />
                        ) : null}
                      </div>
                    )}
                  </div>
                  {typeof priceCents === "number" ? (
                    <div
                      className={`mt-0.5 rounded-md bg-sun-100 px-1.5 py-0.5 text-[11px] font-extrabold text-slate-900 ${
                        strikeDeparturePrice ? "ring-1 ring-slate-400/60" : ""
                      }`}
                      title={strikeDeparturePrice ? t("lodging.strikePrice") : undefined}
                    >
                      <span className={strikeDeparturePrice ? "line-through decoration-2 decoration-slate-700" : undefined}>
                        {centsAsEuroStr(priceCents)}€
                      </span>
                    </div>
                  ) : null}
                  {isCheckoutBoundary ? (
                    <div className="mt-0.5 w-full rounded-md border border-emerald-500/80 bg-emerald-50/95 px-1 py-0.5 text-center text-[10px] font-extrabold leading-tight text-emerald-900 md:text-[11px]">
                      {t("lodging.checkoutOk")}
                    </div>
                  ) : null}
                  {(showArrival || showDeparture) && (
                    <div className="mt-0.5 w-full space-y-0.5 text-center leading-tight">
                      {showArrival ? (
                        <div className="text-[10px] font-extrabold text-red-600 md:text-[11px]">{t("lodging.arrivalMark")}</div>
                      ) : null}
                      {showDeparture ? (
                        <div className="text-[10px] font-extrabold text-red-600 md:text-[11px]">{t("lodging.departureMark")}</div>
                      ) : null}
                    </div>
                  )}
                </div>
              );
            }}
          />
          </React.Suspense>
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
                <div className="text-base font-extrabold tracking-tight text-slate-900">{t("booking.title")}</div>
                <div className="mt-1 text-sm text-slate-600">
                  <span className="font-semibold">{t("booking.from")}</span> {formatDdMmYyyyUtc(select.start)}{" "}
                  <span className="font-semibold">{t("booking.to")}</span> {formatDdMmYyyyUtc(select.end)}{" "}
                  <span className="font-normal text-slate-500">{t("booking.checkoutDay")}</span>
                </div>
              </div>
              <button type="button" className="sdg-btn-soft self-end sm:self-auto" onClick={cancelHomeCalendarSelection}>
                {t("booking.close")}
              </button>
            </div>

            {(pricingPreviewLoading || pricingPreviewError) && (
              <div className="mt-4 space-y-2">
                {pricingPreviewLoading ? (
                  <div className="rounded-2xl border border-slate-200/90 bg-white/60 px-4 py-3 text-sm font-semibold text-slate-600">
                    {t("booking.calculating")}
                  </div>
                ) : null}
                {pricingPreviewError && !pricingPreviewLoading ? (
                  <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">{pricingPreviewError}</div>
                ) : null}
              </div>
            )}

            {pricingPreview ? (
              <div className="mt-4 rounded-2xl border border-emerald-100/90 bg-gradient-to-br from-white/98 to-emerald-50/40 p-4">
                <div className="text-sm font-extrabold tracking-tight text-slate-900">{t("booking.summary")}</div>
                <div className="mt-2 space-y-1 text-sm text-slate-700">
                  <div>
                    <span className="font-semibold">{t("booking.period")}</span>{" "}
                    {t("booking.periodRange", {
                      from: formatDdMmYyyyUtc(pricingPreview.startKey),
                      to: formatDdMmYyyyUtc(pricingPreview.endKey)
                    })}
                    <span className="text-slate-500">{t("booking.checkoutNote")}</span>
                  </div>
                  <div>
                    <span className="font-semibold">{t("booking.arrivalLabel")}</span> {formatDdMmYyyyUtc(pricingPreview.startKey)}
                    {settings?.checkInTime ? (
                      <span className="text-slate-800">
                        {" "}
                        {t("booking.fromTime")} <span className="font-semibold tabular-nums">{settings.checkInTime}</span>
                      </span>
                    ) : null}
                  </div>
                  <div>
                    <span className="font-semibold">{t("booking.departureLabel")}</span> {formatDdMmYyyyUtc(pricingPreview.endKey)}
                    {settings?.checkOutTime ? (
                      <span className="text-slate-800">
                        {" "}
                        {t("booking.untilTime")} <span className="font-semibold tabular-nums">{settings.checkOutTime}</span>
                      </span>
                    ) : null}
                  </div>
                  <div>
                    <span className="font-semibold">{t("booking.nights")}</span> {pricingPreview.nightsCount}
                  </div>
                </div>
                {pricingPreview.priceOnRequest || pricingPreview.nights.some((n) => n.missingConfig) ? (
                  <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950">
                    {t("booking.priceOnRequestNights")}
                  </div>
                ) : null}

                {!pricingPreview.priceOnRequest && pricingPreview.nights.length > 0 ? (
                  <details className="mt-3 text-sm text-slate-700" open={pricingPreview.nights.length <= 7}>
                    <summary className="cursor-pointer font-semibold">{t("booking.nightsDetail")}</summary>
                    <ul className="mt-1 space-y-0.5">
                      {pricingPreview.nights.map((n) => (
                        <li key={n.day} className="flex justify-between gap-2">
                          <span>{formatDdMmYyyyUtc(n.day)}</span>
                          <span className="tabular-nums">{centsAsEuroStr(n.priceCents)} €</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}

                {!pricingPreview.priceOnRequest &&
                ((pricingPreview.totalPromoCents ?? 0) > 0 ||
                  (pricingPreview.stayPromo && (pricingPreview.totalStayPromoCents ?? 0) > 0)) ? (
                  <div className="mt-4 rounded-xl border border-emerald-200/90 bg-emerald-50/60 px-3 py-2.5">
                    <div className="text-xs font-extrabold uppercase tracking-wide text-emerald-950/90">{t("booking.promos")}</div>
                    <ul className="mt-2 space-y-1.5 text-sm text-slate-800">
                      {(pricingPreview.totalPromoCents ?? 0) > 0 ? (
                        <li className="flex justify-between gap-2">
                          <span>{t("booking.calendarPromos")}</span>
                          <span className="shrink-0 font-extrabold tabular-nums text-emerald-800">
                            −{centsAsEuroStr(pricingPreview.totalPromoCents ?? 0)} €
                          </span>
                        </li>
                      ) : null}
                      {pricingPreview.stayPromo && (pricingPreview.totalStayPromoCents ?? 0) > 0 ? (
                        <li className="flex justify-between gap-2">
                          <span>
                            {t("booking.stayPromo", { percent: pricingPreview.stayPromo.promoPercent })}
                            {pricingPreview.stayPromo.label ? ` · ${pricingPreview.stayPromo.label}` : ""}
                          </span>
                          <span className="shrink-0 font-extrabold tabular-nums text-emerald-800">
                            −{centsAsEuroStr(pricingPreview.stayPromo.promoCents ?? 0)} €
                          </span>
                        </li>
                      ) : null}
                    </ul>
                  </div>
                ) : pricingPreview.priceOnRequest ? null : (
                  <p className="mt-3 text-sm text-slate-600">{t("booking.noPromo")}</p>
                )}

                {(pricingPreview.ancillaryFees ?? []).length > 0 && (pricingPreview.ancillaryTotalCents ?? 0) > 0 ? (
                  <div className="mt-4 rounded-xl border border-amber-100/90 bg-amber-50/50 px-3 py-2.5">
                    <div className="text-xs font-extrabold uppercase tracking-wide text-amber-900/90">{t("booking.fees")}</div>
                    <ul className="mt-2 space-y-1 text-sm text-slate-800">
                      {(pricingPreview.ancillaryFees ?? []).map((f) => (
                        <li key={f.id} className="flex justify-between gap-2">
                          <span>
                            {locale === "en" && f.labelEn?.trim()
                              ? f.labelEn
                              : locale === "en"
                                ? `${f.label} (${t("lodging.feeFrenchOnly")})`
                                : f.label}
                          </span>
                          <span className="shrink-0 font-semibold tabular-nums">+{centsAsEuroStr(f.priceCents)} €</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="mt-4 flex flex-wrap items-baseline justify-end gap-x-3 gap-y-1 border-t border-slate-200/80 pt-4">
                  {pricingPreview.priceOnRequest || pricingPreview.totalCents == null ? (
                    <div className="w-full text-right">
                      <div className="text-[12px] font-extrabold uppercase tracking-wide text-slate-500">{t("booking.estimated")}</div>
                      <div className="text-2xl font-extrabold text-slate-900">{t("price.onRequest")}</div>
                    </div>
                  ) : (pricingPreview.ancillaryTotalCents ?? 0) > 0 ? (
                    <div className="w-full space-y-2 text-right">
                      <div className="flex flex-wrap items-baseline justify-end gap-x-3 gap-y-1">
                        {pricingPreview.totalBeforePromoCents != null &&
                        pricingPreview.totalCents < pricingPreview.totalBeforePromoCents ? (
                          <span className="text-lg font-semibold tabular-nums text-slate-400 line-through decoration-slate-400">
                            {centsAsEuroStr(pricingPreview.totalBeforePromoCents)} €
                          </span>
                        ) : null}
                        <div>
                          <div className="text-[12px] font-extrabold uppercase tracking-wide text-slate-500">{t("booking.stayNights")}</div>
                          <div className="text-xl font-extrabold tabular-nums text-slate-900">
                            {centsAsEuroStr(pricingPreview.totalCents)} €
                          </div>
                        </div>
                      </div>
                      <div>
                        <div className="text-[12px] font-extrabold uppercase tracking-wide text-slate-500">{t("booking.totalFees")}</div>
                        <div className="text-2xl font-extrabold tabular-nums text-slate-900">
                          {centsAsEuroStr(pricingPreview.grandTotalCents ?? pricingPreview.totalCents)} €
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      {pricingPreview.totalBeforePromoCents != null &&
                      pricingPreview.totalCents < pricingPreview.totalBeforePromoCents ? (
                        <span className="text-xl font-semibold tabular-nums text-slate-400 line-through decoration-slate-400">
                          {centsAsEuroStr(pricingPreview.totalBeforePromoCents)} €
                        </span>
                      ) : null}
                      <div className="text-right">
                        <div className="text-[12px] font-extrabold uppercase tracking-wide text-slate-500">{t("booking.estimated")}</div>
                        <div className="text-2xl font-extrabold tabular-nums text-slate-900">
                          {centsAsEuroStr(pricingPreview.totalCents)} €
                        </div>
                      </div>
                    </>
                  )}
                </div>
                <p className="mt-3 text-sm text-slate-700">
                  {pricingPreview.depositCents
                    ? t("booking.deposit", { euros: centsAsEuroStr(pricingPreview.depositCents) })
                    : t("booking.noDeposit")}
                  {pricingPreview.depositCents && pricingPreview.depositReturnDays != null
                    ? ` ${t("booking.depositReturn", { count: pricingPreview.depositReturnDays })}`
                    : ""}
                </p>
                <p className="mt-3 text-center text-[12px] leading-snug text-slate-500">
                  {t("booking.estimateHint")}
                </p>
              </div>
            ) : null}

            {state.status === "authed" && state.me.role !== "CLIENT" ? (
              <div className="mt-4 rounded-2xl border border-sun-200 bg-sun-50 p-3 text-sm text-slate-800">{t("booking.managerNote")}</div>
            ) : (
              <>
                {state.status !== "authed" && (
                  <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                    <div>
                      <label htmlFor="f-homepage-1891" className="sdg-label">{t("booking.name")}</label>
                      <input id="f-homepage-1891" className="sdg-input" value={guestName} onChange={(e) => setGuestName(e.target.value)} />
                    </div>
                    <div>
                      <label htmlFor="f-homepage-1895" className="sdg-label">{t("booking.email")}</label>
                      <input id="f-homepage-1895" className="sdg-input" value={guestEmail} onChange={(e) => setGuestEmail(e.target.value)} type="email" />
                    </div>
                    <div>
                      <label htmlFor="f-homepage-1899" className="sdg-label">{t("booking.phone")}</label>
                      <input id="f-homepage-1899" className="sdg-input" value={guestPhone} onChange={(e) => setGuestPhone(e.target.value)} />
                    </div>
                    {awaitingCode ? (
                      <div className="md:col-span-3">
                        <p role="status" className="mb-2 text-sm font-semibold text-slate-700">{t("booking.codeSent")}</p>
                        <label className="sdg-label" htmlFor="booking-code">{t("booking.code")}</label>
                        <input id="booking-code" className="sdg-input max-w-xs" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={emailCode} onChange={(e) => setEmailCode(e.target.value)} />
                        <button type="button" className="sdg-btn-soft mt-2" disabled={submitting} onClick={() => void submit(true)}>{t("booking.codeResend")}</button>
                      </div>
                    ) : null}
                  </div>
                )}
                <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div>
                    <label htmlFor="f-homepage-1914" className="sdg-label">{t("booking.guestCount")}</label>
                    <input id="f-homepage-1914" className="sdg-input" type="number" min={1} max={capacityOverflowRequested ? 30 : (lodgingFacts?.maxGuests ?? 30)} inputMode="numeric" value={guestCount} onChange={(e) => setGuestCount(e.target.value)} />
                  </div>
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input
                      type="checkbox"
                      checked={capacityOverflowRequested}
                      onChange={(e) => setCapacityOverflowRequested(e.target.checked)}
                    />
                    {t("booking.overflow")}
                  </label>
                </div>
                <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div>
                    <label htmlFor="f-homepage-1928" className="sdg-label">{t("booking.message")}</label>
                    <textarea id="f-homepage-1928" className="sdg-input min-h-[100px]" value={notes} onChange={(e) => setNotes(e.target.value)} />
                  </div>
                  <div>
                    <label htmlFor="f-homepage-1932" className="sdg-label">{t("booking.equipment")}</label>
                    <textarea id="f-homepage-1932" className="sdg-input min-h-[100px]" value={equipment} onChange={(e) => setEquipment(e.target.value)} />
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
                    {settings?.maintenanceMode ? t("booking.suspended") : t("booking.send")}
                  </button>
                  <button type="button" className="sdg-btn-soft" onClick={cancelHomeCalendarSelection}>
                    {t("booking.cancel")}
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
      )}
    </>
  );
}

