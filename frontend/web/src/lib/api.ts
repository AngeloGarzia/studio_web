// Mobile-first + sécurité: pas de secret côté front.
// Dev: chemin relatif + proxy Vite (`/api` -> backend).
// Prod (front/back séparés): définir VITE_API_URL = origine de l’API, sans slash final.
import type { AppRole } from "./roles";
import { detectLocale } from "./i18n";

function normalizeApiOrigin(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.trim().replace(/\/+$/, "");
}

export const API_BASE = normalizeApiOrigin(import.meta.env.VITE_API_URL);
const API_PREFIX = "/api";

/** Chemin API absolu ou relatif (images, liens). */
export function apiUrl(path: string): string {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${API_BASE}${suffix.startsWith("/api") ? suffix : `${API_PREFIX}${suffix}`}`;
}

/** URL média (chemin `/api/...` de l’API, ou URL absolue S3). */
export function mediaUrl(path: string | null | undefined): string {
  if (!path) return "";
  if (/^https?:\/\//i.test(path) || path.startsWith("blob:") || path.startsWith("data:")) return path;
  if (path.startsWith("/")) return `${API_BASE}${path}`;
  return path;
}

export type ApiError = { error: string; issues?: Array<{ path?: Array<string | number>; message?: string }> };

export function readApiError(err: unknown): {
  code: string;
  message: string;
  issues: Array<{ path?: Array<string | number>; message?: string }>;
} {
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    const issues = Array.isArray(rec.issues)
      ? rec.issues.flatMap((issue) => {
          if (!issue || typeof issue !== "object") return [];
          const row = issue as { path?: unknown; message?: unknown };
          const path = Array.isArray(row.path)
            ? row.path.filter((part): part is string | number => typeof part === "string" || typeof part === "number")
            : undefined;
          return [{ path, message: typeof row.message === "string" ? row.message : undefined }];
        })
      : [];
    return {
      code: typeof rec.error === "string" ? rec.error : "",
      message: typeof rec.message === "string" ? rec.message : "",
      issues
    };
  }
  if (err instanceof Error) return { code: "", message: err.message, issues: [] };
  return { code: "", message: "", issues: [] };
}

export type SocialLink = { label: string; url: string };

export function parseSocialLinks(raw: unknown): SocialLink[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { label?: unknown; url?: unknown };
    const label = typeof row.label === "string" ? row.label : "";
    const url = typeof row.url === "string" ? row.url : "";
    return label || url ? [{ label, url }] : [];
  });
}

export type PublicSettings = {
  studioName: string;
  heroPoints: string;
  heroPointsEn: string;
  ownerName: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  publicEmail: string | null;
  lodgingType: string | null;
  surfaceM2: number | null;
  equipments: string[];
  socialLinks: unknown;
  minNights: number;
  checkInTime: string | null;
  checkOutTime: string | null;
  maintenanceMode: boolean;
};

export type AdminSettings = PublicSettings & {
  id?: string;
  bookingAutoConfirm?: boolean;
  latitude?: number | null;
  longitude?: number | null;
};

export type PublicCalendar = {
  bookings: Array<{ startDate: string; endDate: string }>;
  blocks: Array<{ startDate: string; endDate: string }>;
  dayConfigs: Array<{
    date: string;
    priceCents: number;
    arrivalAllowed?: boolean;
    departureAllowed?: boolean;
    promoPercent?: number | null;
    promoLabel?: string | null;
  }>;
};

export type BookingStatus = "PENDING" | "CONFIRMED" | "CANCELLED" | "EXPIRED";

export type FromPrice = { amountCents: number; period: "NIGHT" | "WEEK" | "MONTH" };
export type StayCheck = {
  bookable: boolean;
  reason: "MIN_NIGHTS" | "NO_PRICE" | "PAST_DATES" | "MAINTENANCE_MODE" | "ARRIVAL_NOT_ALLOWED" | "DEPARTURE_NOT_ALLOWED" | null;
  nights: number;
  totalCents: number | null;
};
export type ExpectedProposal = { priceCents: number | null; startDate: string; endDate: string; depositCents: number | null; ancillaryTotalCents: number };
export type ClientInvitationDetails = {
  status: string;
  lodgingName: string;
  startDate: string;
  endDate: string;
  notes: string | null;
  platform: string | null;
  firstName: string;
  lastName: string;
  phone: string;
  expiresAt: string;
};

export type DecisionDetails = {
  lodgingName?: string;
  startDate: string;
  endDate: string;
  ancillaryTotalCents?: number;
  proposedPriceCents?: number | null;
  initialPriceCents?: number | null;
  depositCents?: number | null;
  agreedPriceCents?: number | null;
  extensionStartDate?: string | null;
  extensionEndDate?: string | null;
  extensionPriceCents?: number | null;
  expiresAt?: string | null;
};

export type ClientBooking = Omit<DecisionDetails, "expiresAt"> & {
  extensionStatus?: "NONE" | "PENDING" | "ACCEPTED" | "REFUSED";
  extensionExpiresAt?: string | null;
  id: string;
  startDate: string;
  endDate: string;
  status: BookingStatus;
  notes: string | null;
  equipment: string | null;
  proposedPriceCents?: number | null;
  priceProposalStatus?: "NONE" | "PENDING" | "ACCEPTED" | "REFUSED" | null;
  respondBy?: string | null;
  everConfirmedAt?: string | null;
  agreedTermsFrozenAt?: string | null;
};

export type AdminBooking = ClientBooking & {
  rawStatus?: BookingStatus;
  platform?: string | null;
  platformImageType?: string | null;
  user?: { email: string; profileName: string | null; phone: string | null } | null;
};

export type AdminBookingDetail = {
  booking: ClientBooking & {
    status: BookingStatus;
    platform?: string | null;
    platformImageType?: string | null;
    user?: {
      id?: string;
      email: string;
      profileName: string | null;
      firstName: string | null;
      lastName: string | null;
      phone: string | null;
      residenceAddress: string | null;
    } | null;
  };
  pricing: {
    nightsCount: number;
    priceOnRequest: boolean;
    totalBeforePromoCents: number | null;
    totalPromoCents: number | null;
    totalAfterDayPromosCents: number | null;
    stayPromo: { label: string | null; promoPercent: number } | null;
    totalStayPromoCents: number | null;
    totalCents: number | null;
    nights: Array<{
      day: string;
      priceCents: number;
      promoPercent: number | null;
      promoLabel: string | null;
      promoCents: number;
      finalCents: number;
      missingConfig: boolean;
    }>;
    ancillaryFees: Array<{ id?: string; label: string; labelEn?: string; priceCents: number }>;
    ancillaryTotalCents: number;
    grandTotalCents: number | null;
  };
};

export type StayPromoRule = {
  id: string;
  validFrom: string;
  validToInclusive: string;
  minStayNights: number;
  promoPercent: number;
  label: string | null;
  active: boolean;
};

export type PortfolioMedia = {
  id: string;
  title: string | null;
  type: string;
  publicUrl: string | null;
  order: number;
  isPublished: boolean;
  thumbUrl: string | null;
  url: string;
};

export type AccessLogRow = {
  id: string;
  createdAt: string;
  ip: string | null;
  method: string;
  path: string;
  userRole: string | null;
  userAgent: string | null;
};

export type ChatConversation = {
  id: string;
  clientId: string;
  client?: { email: string; profileName: string | null } | null;
  unreadForAdmin?: number;
};

export type ChatMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  body: string;
  createdAt: string;
  sender?: { role: string; profileName: string | null; email: string };
};

export type AdminSettingsPayload = {
  studioName?: string;
  heroPoints?: string;
  heroPointsEn?: string;
  ownerName?: string | null;
  address?: string | null;
  city?: string | null;
  phone?: string | null;
  publicEmail?: string | null;
  lodgingType?: string | null;
  surfaceM2?: number | null;
  equipments?: string[];
  socialLinks?: SocialLink[];
  minNights?: number;
  checkInTime?: string | null;
  checkOutTime?: string | null;
  bookingAutoConfirm?: boolean;
  maintenanceMode?: boolean;
  acceptEmpty?: string[];
};

export type DirectoryAccount = {
  id: string;
  email: string;
  profileName: string;
  phone: string;
  role: AppRole;
  isGuest?: boolean;
};

export type DirectoryOwner = {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: string;
  isCompany: boolean;
  companyName: string;
  establishments: Array<{ id: string; name: string }>;
  hasSignature: boolean;
  user: Omit<DirectoryAccount, "isGuest"> | null;
  subscription?: { year: number; status: string };
};

export type DirectoryTenant = {
  id: string;
  establishmentId: string;
  establishmentName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  formerAddress: string;
  visaNumber: string;
  nationality: string;
  birthDate: string;
  leaseStart: string;
  user: Omit<DirectoryAccount, "isGuest"> | null;
};

export type DirectoryManager = {
  id: string;
  email: string;
  profileName: string;
  phone: string;
  establishments: Array<{ id: string; name: string }>;
};

export type DirectoryPayload = {
  owners: DirectoryOwner[];
  tenants: DirectoryTenant[];
  users: DirectoryAccount[];
  establishments: Array<{ id: string; name: string }>;
  managers?: DirectoryManager[];
  mail?: { ok: true; to: string } | { ok: false; error: string };
};

type DirectoryAccountInput = { email: string; profileName: string; phone: string; role: AppRole; password: string };

export type DirectoryOwnerPayload = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: string;
  isCompany: boolean;
  companyName: string;
  userId: string;
  account: DirectoryAccountInput | null;
};

export type DirectoryTenantPayload = Omit<DirectoryOwnerPayload, "address" | "isCompany" | "companyName"> & {
  establishmentId: string;
  formerAddress: string;
  visaNumber: string;
  nationality: string;
  birthDate: string;
  leaseStart: string;
};

async function requestBlob(path: string, init?: RequestInit): Promise<Blob> {
  const res = await fetch(`${API_BASE}${API_PREFIX}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-Locale": detectLocale(),
      ...(init?.headers ?? {})
    },
    credentials: "include"
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw data as ApiError;
  }
  return res.blob();
}

async function postForm<T>(path: string, payload: unknown, files: File[]): Promise<T> {
  const form = new FormData();
  form.append("payload", JSON.stringify(payload));
  for (const file of files) form.append("attachments", file, file.name);
  const res = await fetch(`${API_BASE}${API_PREFIX}${path}`, { method: "POST", body: form, credentials: "include" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw data as ApiError;
  return data as T;
}

async function request<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${API_PREFIX}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-Locale": detectLocale(),
      ...(init?.headers ?? {})
    },
    credentials: "include"
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw data as ApiError;
  return data as T;
}

export const PAGE_SIZE = 100;
export const CHAT_PAGE_SIZE = 50;
const pageUrl = (path: string, offset: number) => `${path}${path.includes("?") ? "&" : "?"}limit=${PAGE_SIZE}&offset=${offset}`;

/** Une seule page par défaut : la suite se charge à la demande. */
async function requestPages<T>(path: string, pages = 1): Promise<T[]> {
  const all: T[] = [];
  for (let i = 0; i < pages; i++) {
    const rows = await request<T[]>(pageUrl(path, i * PAGE_SIZE));
    if (!Array.isArray(rows)) return all;
    all.push(...rows);
    if (rows.length < PAGE_SIZE) return all;
  }
  return all;
}

export const directoryCounts = (d: DirectoryPayload | null) =>
  [d?.owners, d?.tenants, d?.users, d?.establishments, d?.managers].map((rows) => rows?.length ?? 0);

const withQuery = (path: string, params: Record<string, string | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  return q.toString() ? `${path}?${q}` : path;
};

async function requestDirectory(pages = 1, q = ""): Promise<DirectoryPayload> {
  const path = withQuery("/admin/directory", { q: q.slice(0, 120) });
  const keys = ["owners", "tenants", "users", "establishments", "managers"] as const;
  const all = await request<DirectoryPayload>(pageUrl(path, 0));
  let last = all;
  for (let i = 1; i < pages && directoryCounts(last).some((n) => n >= PAGE_SIZE); i++) {
    last = await request<DirectoryPayload>(pageUrl(path, i * PAGE_SIZE));
    for (const k of keys) (all[k] as unknown[] | undefined)?.push(...(last[k] ?? []));
  }
  return all;
}

export type IcalRelease = { id: string; nights: number; cumulativeNights: number; rangesTotal: number; ranges: Array<{ startDate: string; endDate: string }> };
export type IcalFeed = { id: string; provider: string; lastSyncAt: string | null; lastAttemptAt: string | null; lastError: string | null; blocks: number; release?: IcalRelease | null };
export type IcalHeldFeed = IcalFeed & { establishmentId: string; lodgingName: string; heldSince: string | null };
export type IcalConflict = { id: string; provider: string; lodgingName: string; startDate: string; endDate: string; bookingStart: string; bookingEnd: string };
export type IcalOverview = { enabled?: boolean; trial?: boolean; feeds: IcalFeed[]; exportCreatedAt: string | null; conflicts: IcalConflict[] };

export const api = {
  adminIcal: () => request<IcalOverview>("/admin/ical"),
  adminAddIcalFeed: (url: string) => request<IcalFeed>("/admin/ical/feeds", { method: "POST", body: JSON.stringify({ url }) }),
  adminSyncIcalFeed: (id: string, acceptRelease?: string) => request<IcalFeed>(`/admin/ical/feeds/${id}/sync`, { method: "POST", ...(acceptRelease ? { body: JSON.stringify({ acceptRelease }) } : {}) }),
  adminSubscriptionReminders: () => request<{ active: boolean; amountCents?: number; paymentMethod?: string }>("/admin/subscription-reminders"),
  adminRemoveIcalFeed: (id: string) => request<{ ok: true }>(`/admin/ical/feeds/${id}`, { method: "DELETE" }),
  adminCreateIcalExport: () => request<{ path: string }>("/admin/ical/export", { method: "POST" }),
  adminRevokeIcalExport: () => request<{ ok: true }>("/admin/ical/export", { method: "DELETE" }),
  adminIcalConflicts: () => request<IcalConflict[]>("/admin/ical-conflicts"),
  adminIcalHeld: () => request<IcalHeldFeed[]>("/admin/ical-held"),
  adminResolveIcalHeld: (id: string, acceptRelease: string) =>
    request<IcalHeldFeed>(`/admin/ical-held/${id}/resolve`, { method: "POST", body: JSON.stringify({ acceptRelease }) }),
  adminStorageFailures: () => request<Array<{ id: string; key: string; lastError: string; createdAt: string }>>("/admin/storage-failures"),
  adminUnverifiedListings: (pages = 1) =>
    requestPages<{ id: string; name: string; owners: Array<{ id: string; firstName: string; lastName: string; email: string | null; phone: string | null }> }>("/admin/unverified-listings", pages),
  setupPasswordDetails: (token: string) =>
    request<{ confirmProfile: boolean; profileName?: string; phone?: string; residenceAddress?: string }>("/auth/setup-password/details", { method: "POST", body: JSON.stringify({ token }) }),
  adminMailFailures: (pages = 1) =>
    requestPages<{ status?: string; id: string; label: string; toEmail: string; subject: string; attempts: number; lastError: string; createdAt: string }>("/admin/mail-failures", pages),
  health: () => request<{ ok: boolean }>("/health"),
  publicPing: () => request<{ ok: boolean }>("/public/ping", { method: "POST" }),

  me: () => request<{ id: string; email: string; role: AppRole; profileName?: string; phone?: string }>("/me"),
  savePreferredLocale: (locale: "fr" | "en") =>
    request<{ ok: true }>("/me/locale", { method: "PUT", body: JSON.stringify({ locale }) }),
  login: (email: string, password: string) => request("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  setupPassword: (token: string, password: string, profile?: { profileName: string; phone: string; residenceAddress?: string }) =>
    request("/auth/setup-password", { method: "POST", body: JSON.stringify({ token, password, ...profile }) }),
  forgotPassword: (email: string) =>
    request<{ ok: true }>("/auth/forgot-password", { method: "POST", body: JSON.stringify({ email }) }),
  logout: () => request("/auth/logout", { method: "POST" }),
  register: (payload: { email: string; profileName?: string; phone?: string }) =>
    request<{ id: string; email: string; role: AppRole } | { ok: true }>("/auth/register", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  publicSettings: () => request<PublicSettings>("/public/settings"),
  publicEstablishments: (query?: {
    place?: string;
    arrival?: string;
    departure?: string;
    travelers?: string;
    pmr?: string;
    nearThermes?: string;
  }) => {
    const params = new URLSearchParams();
    if (query?.place) params.set("place", query.place);
    if (query?.arrival) params.set("arrival", query.arrival);
    if (query?.departure) params.set("departure", query.departure);
    if (query?.travelers) params.set("travelers", query.travelers);
    if (query?.pmr) params.set("pmr", query.pmr);
    if (query?.nearThermes) params.set("nearThermes", query.nearThermes);
    const suffix = params.toString();
    return request<
      Array<{
        id: string;
        slug: string;
        name: string;
        rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
        summary: string;
        summaryEn?: string;
        descriptionEn?: string;
        city: string;
        distanceThermesKm: number | null;
        surfaceM2: number | null;
        maxGuests: number | null;
        pmrAccessible?: boolean;
        equipments: string[];
        priceFrom: FromPrice | null;
        monthlyChargesCents?: number;
        minNights?: number;
        tourismRegistrationNumber?: string | null;
        stay?: StayCheck;
        coverUrl: string | null;
        ringImages: string[];
      }>
    >(`/public/establishments${suffix ? `?${suffix}` : ""}`);
  },
  publicMonthlyEstablishments: () =>
    request<
      Array<{
        id: string;
        slug: string;
        name: string;
        rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
        summary: string;
        summaryEn?: string;
        descriptionEn?: string;
        city: string;
        distanceThermesKm: number | null;
        surfaceM2: number | null;
        maxGuests: number | null;
        equipments: string[];
        pmrAccessible?: boolean;
        priceFrom: FromPrice | null;
        monthlyChargesCents?: number;
        minNights?: number;
        tourismRegistrationNumber?: string | null;
        stay?: StayCheck;
        coverUrl: string | null;
        ringImages: string[];
      }>
    >("/public/monthly-establishments"),
  publicReviews: (slug: string, offset: number) =>
    request<Array<{ rating: number; body: string; ownerReply: string | null; createdAt: string }>>(`/public/establishments/by-slug/${encodeURIComponent(slug)}/reviews?offset=${offset}`),
  publicEstablishmentBySlug: (slug: string) =>
    request<{
      id: string;
      slug: string;
      name: string;
      rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
      summary: string;
      description: string;
      descriptionEn?: string;
      cancellationPolicyEn?: string;
      city: string;
      distanceThermesKm: number | null;
      surfaceM2: number | null;
      maxGuests: number | null;
      pmrAccessible?: boolean;
      petsAllowed?: boolean | null;
      smokingAllowed?: boolean | null;
      partiesAllowed?: boolean | null;
      cancellationPolicy?: string;
      depositCents?: number | null;
      depositReturnDays?: number | null;
      checkInTime?: string | null;
      checkOutTime?: string | null;
      reviewsTotal?: number,
      reviews?: Array<{ rating: number; body: string; ownerReply: string | null; createdAt: string }>;
      equipments: string[];
      priceFrom: FromPrice | null;
        monthlyChargesCents?: number;
        minNights?: number;
        tourismRegistrationNumber?: string | null;
        stay?: StayCheck;
      coverUrl: string | null;
      ringImages: string[];
    }>(`/public/establishments/by-slug/${encodeURIComponent(slug)}`),
  publicVisit: () => request<{ establishmentId: string | null }>("/public/visit"),
  choosePublicEstablishment: (id: string) =>
    request<{ ok: true; establishmentId: string }>(`/public/establishments/${id}/choose`, { method: "POST" }),
  clearPublicEstablishment: () => request<{ ok: true }>("/public/establishments/choice", { method: "DELETE" }),
  adminEstablishmentImages: (id: string) =>
    request<Array<{ id: string; title: string | null; thumbUrl: string }>>(`/admin/establishments/${id}/images`),
  publicAncillaryFees: () => request<Array<{ id: string; label: string; labelEn?: string; priceCents: number }>>("/public/ancillary-fees"),
  publicPortfolio: () =>
    request<
      Array<{
        id: string;
        title?: string | null;
        type: string;
        url?: string | null;
        thumbUrl?: string | null;
        publicUrl?: string | null;
        order?: number;
        isPublished?: boolean;
      }>
    >("/public/portfolio"),
  publicStayPromoRules: () =>
    request<Array<{ id: string; validFrom: string; validToInclusive: string; minStayNights: number; promoPercent: number; label?: string | null }>>(
      "/public/stay-promo-rules"
    ),
  publicBookingPricingPreview: (payload: { startDate: string; endDate: string }) =>
    request<{
      nightsCount: number;
      startKey: string;
      endKey: string;
      priceOnRequest: boolean;
      totalBeforePromoCents: number | null;
      totalPromoCents: number | null;
      totalAfterDayPromosCents: number | null;
      stayPromo: {
        label: string | null;
        promoPercent: number;
        promoCents: number | null;
      } | null;
      totalStayPromoCents: number | null;
      totalCents: number | null;
      nights: Array<{
        day: string;
        priceCents: number;
        promoPercent: number | null;
        promoLabel: string | null;
        promoCents: number;
        missingConfig: boolean;
      }>;
      ancillaryFees: Array<{ id: string; label: string; labelEn?: string; priceCents: number }>;
      ancillaryTotalCents: number;
      grandTotalCents: number | null;
      depositCents?: number | null;
      depositReturnDays?: number | null;
      acceptEmpty?: string[];
    }>("/public/booking-pricing-preview", { method: "POST", body: JSON.stringify(payload) }),
  publicBookingRequest: (payload: { startDate: string; endDate: string; name?: string; email?: string; phone?: string; notes?: string; equipment?: string; guestCount?: number; capacityOverflowRequested?: boolean; locale?: "fr" | "en"; verificationCode?: string }) =>
    request<{ ok: true; verificationRequired?: boolean }>("/public/booking-request", { method: "POST", body: JSON.stringify(payload) }),
  publicCalendar: (from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    const qs = q.toString();
    return request<PublicCalendar>(`/public/calendar${qs ? `?${qs}` : ""}`);
  },
  adminCalendar: (from?: string, to?: string) => {
    const q = new URLSearchParams();
    if (from) q.set("from", from);
    if (to) q.set("to", to);
    const qs = q.toString();
    return request<PublicCalendar>(`/admin/calendar${qs ? `?${qs}` : ""}`);
  },

  createBooking: (payload: { startDate: string; endDate: string; notes?: string; equipment?: string; guestCount?: number; capacityOverflowRequested?: boolean; locale?: "fr" | "en" }) =>
    request("/bookings", { method: "POST", body: JSON.stringify(payload) }),
  myBookings: (pages = 1) => requestPages<ClientBooking>("/bookings/me", pages),

  adminBookings: (pages = 1) => requestPages<AdminBooking>("/admin/bookings", pages),
  /** Recherche sur tout l’historique, côté serveur. */
  adminSearchBookings: (f: { q?: string; status?: string; started?: boolean }, pages = 1) =>
    requestPages<AdminBooking>(withQuery("/admin/bookings", { q: f.q?.slice(0, 120), status: f.status, started: f.started ? "1" : undefined }), pages),
  adminBookingsInRange: (from: string, to: string) =>
    requestPages<AdminBooking>(`/admin/bookings?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, Number.POSITIVE_INFINITY),
  adminClients: () =>
    request<
      Array<{
        id: string;
        email: string;
        profileName: string | null;
        firstName: string | null;
        lastName: string | null;
        phone: string | null;
        residenceAddress: string | null;
      }>
    >("/admin/clients"),
  adminUpdateBooking: (id: string, payload: {
    startDate: string;
    endDate: string;
    notes?: string;
    platform?: string | null;
    residenceAddress?: string;
    firstName?: string;
    lastName?: string;
    phone?: string;
    extensionPriceCents?: number;
  }) => request<{ ok: true }>(`/admin/bookings/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminCreateBooking: (payload: {
    startDate: string;
    endDate: string;
    notes?: string;
    platform?: string;
    residenceAddress?: string;
    firstName?: string;
    lastName?: string;
    clientId?: string;
    client?: { firstName: string; lastName: string; email: string; phone: string };
  }) =>
    request<{
      booking: { id: string } | null;
      clientCreated: boolean;
      invitation?: { id: string; status: string; startDate: string; endDate: string; expiresAt: string };
    }>("/admin/bookings", { method: "POST", body: JSON.stringify(payload) }),
  adminUploadBookingPlatformImage: async (id: string, file: File) => {
    const res = await fetch(`${API_BASE}${API_PREFIX}/admin/bookings/${id}/platform-image`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": file.type || "image/jpeg" },
      body: file
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw data as ApiError;
    return data as { ok: true };
  },
  adminDeleteBooking: (id: string) => request<{ ok: true }>(`/admin/bookings/${id}`, { method: "DELETE" }),
  adminBookingDetail: (id: string) => request<AdminBookingDetail>(`/admin/bookings/${id}`),
  adminSetBookingStatus: (id: string, status: "PENDING" | "CONFIRMED" | "CANCELLED") =>
    request(`/admin/bookings/${id}/status`, { method: "POST", body: JSON.stringify({ status }) }),
  adminSendBookingEmail: (id: string) =>
    request<{ ok: true; to: string; owners?: string[] }>(`/admin/bookings/${id}/send-email`, { method: "POST" }),
  adminProposeBooking: (id: string, payload: { proposedStart: string; proposedEnd: string; message: string }) =>
    request<{ ok: true; to: string }>(`/admin/bookings/${id}/proposal`, { method: "POST", body: JSON.stringify(payload) }),
  adminSendQuittance: (
    id: string,
    payload: {
      bailleurName: string;
      bailleurAddress: string;
      bailleurPhone: string;
      bailleurEmail: string;
      tenantName: string;
      logement: string;
      periodFrom: string;
      periodTo: string;
      rentCents: number;
      chargesCents: number;
      receivedCents: number;
      paymentDate: string;
      paymentMethod: string;
      place: string;
      issueDate: string;
      feeLines: Array<{ label: string; priceCents: number }>;
    },
    files: File[] = []
  ) => postForm<{ ok: true; to: string; owners?: string[] }>(`/admin/bookings/${id}/quittance`, payload, files),
  adminCreateBlock: (payload: { startDate: string; endDate: string; reason?: string }) =>
    request("/admin/blocks", { method: "POST", body: JSON.stringify(payload) }),
  adminDeleteBlock: (id: string) => request(`/admin/blocks/${id}`, { method: "DELETE" }),
  adminClearBlocks: (payload: { startDate: string; endDate: string }) =>
    request("/admin/blocks/clear", { method: "POST", body: JSON.stringify(payload) }),
  adminUnblockDay: (day: string) => request("/admin/blocks/unblock-day", { method: "POST", body: JSON.stringify({ day }) }),
  adminUpsertDayConfig: (payload: { from: string; to: string; priceCents: number; arrivalAllowed?: boolean; departureAllowed?: boolean; promoPercent?: number | null; promoLabel?: string | null }) =>
    request("/admin/day-config", { method: "PUT", body: JSON.stringify(payload) }),

  adminStayPromoRules: () => request<StayPromoRule[]>("/admin/stay-promo-rules"),
  adminCreateStayPromoRule: (payload: {
    validFrom: string;
    validToInclusive: string;
    minStayNights: number;
    promoPercent: number;
    label?: string | null;
    active?: boolean;
  }) => request("/admin/stay-promo-rules", { method: "POST", body: JSON.stringify(payload) }),
  adminUpdateStayPromoRule: (
    id: string,
    payload: Partial<{
      validFrom: string;
      validToInclusive: string;
      minStayNights: number;
      promoPercent: number;
      label: string | null;
      active: boolean;
    }>
  ) => request(`/admin/stay-promo-rules/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminDeleteStayPromoRule: (id: string) => request(`/admin/stay-promo-rules/${id}`, { method: "DELETE" }),

  adminPortfolio: () => request<PortfolioMedia[]>("/admin/portfolio"),
  adminUploadPortfolio: (payload: { title?: string; type: "image" | "video"; filename: string; contentType: string; byteSize: number; isPublished?: boolean }) =>
    request<{ media: PortfolioMedia; uploadUrl: string }>("/admin/portfolio/upload", { method: "POST", body: JSON.stringify(payload) }),
  adminConfirmUpload: (id: string) => request(`/admin/portfolio/${id}/confirm`, { method: "POST" }),
  adminGenerateThumbnail: (id: string) => request(`/admin/portfolio/${id}/thumbnail`, { method: "POST" }),
  adminUpdateMedia: (id: string, payload: { title?: string; publicUrl?: string | null; order?: number; isPublished?: boolean }) =>
    request(`/admin/portfolio/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminDeleteMedia: (id: string) => request(`/admin/portfolio/${id}`, { method: "DELETE" }),

  adminGetSettings: () => request<AdminSettings | null>("/admin/settings"),
  adminSaveSettings: (payload: AdminSettingsPayload) => request("/admin/settings", { method: "PUT", body: JSON.stringify(payload) }),

  adminAncillaryFees: () =>
    request<Array<{ id: string; label: string; labelEn?: string; priceCents: number; sortOrder: number; active: boolean; createdAt: string; updatedAt: string }>>(
      "/admin/ancillary-fees"
    ),
  adminCreateAncillaryFee: (payload: { label: string; labelEn?: string; priceCents: number; active?: boolean; sortOrder?: number }) =>
    request("/admin/ancillary-fees", { method: "POST", body: JSON.stringify(payload) }),
  adminUpdateAncillaryFee: (
    id: string,
    payload: Partial<{ label: string; labelEn: string; priceCents: number; active: boolean; sortOrder: number }>
  ) => request(`/admin/ancillary-fees/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminDeleteAncillaryFee: (id: string) => request(`/admin/ancillary-fees/${id}`, { method: "DELETE" }),

  adminAccessLogs: (take?: number) => request<AccessLogRow[]>(`/admin/access-logs${take ? `?take=${take}` : ""}`),

  adminEstablishments: () =>
    request<
      Array<{
        id: string;
        name: string;
        rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
        tenants: Array<{ id: string; name: string; email: string | null; phone: string | null; formerAddress: string | null }>;
        owners: Array<{
          id: string;
          firstName: string;
          lastName: string;
          email: string | null;
          phone: string | null;
          address: string | null;
          isCompany: boolean;
          companyName: string | null;
          hasSignature: boolean;
        }>;
        monthlyRentCents?: number;
        monthlyChargesCents?: number;
        address: string | null;
        city: string;
        latitude: number | null;
        longitude: number | null;
        studioName: string;
        description: string;
        descriptionEn?: string;
        cancellationPolicyEn?: string;
        summary: string;
        coverMediaId: string | null;
        coverUrl: string | null;
        ringImages: string[];
        isVisible: boolean;
        publicationStatus?: string;
        tourismRegistrationNumber?: string | null;
        petsAllowed?: boolean | null;
        smokingAllowed?: boolean | null;
        partiesAllowed?: boolean | null;
        pmrAccessible?: boolean;
        cancellationPolicy?: string;
        depositCents?: number | null;
        depositReturnDays?: number | null;
        maxGuests: number | null;
        slug: string;
        archivedAt?: string | null;
        active: boolean;
      }>
    >("/admin/establishments"),
  adminCreateEstablishment: (payload: { name: string; rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY" }) =>
    request<{ id: string; name: string; rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY"; active: boolean }>(
      "/admin/establishments",
      { method: "POST", body: JSON.stringify(payload) }
    ),
  adminUpdateEstablishment: (
    id: string,
    payload: Partial<{
      name: string;
      address: string;
      city: string;
      description: string;
      descriptionEn?: string;
      cancellationPolicyEn?: string;
      coverMediaId: string | null;
      rentalKind: "FURNISHED_TOURISM" | "UNFURNISHED_MONTHLY";
      isVisible: boolean;
      maxGuests: number | null;
      tenantName: string | null;
      tenantEmail: string | null;
      monthlyRentCents: number;
      monthlyChargesCents: number;
      tourismRegistrationNumber?: string | null;
      petsAllowed?: boolean | null;
      smokingAllowed?: boolean | null;
      partiesAllowed?: boolean | null;
      pmrAccessible?: boolean;
      cancellationPolicy?: string;
      depositCents?: number | null;
      depositReturnDays?: number | null;
    }>
  ) => request(`/admin/establishments/${id}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminRequestPublication: (id: string) =>
    request(`/admin/establishments/${id}/publication-request`, { method: "POST" }),
  adminPublishEstablishment: (id: string, acceptEmpty: string[] = []) =>
    request(`/admin/establishments/${id}/publish`, { method: "POST", body: JSON.stringify({ acceptEmpty }) }),
  adminArchiveEstablishment: (id: string) => request(`/admin/establishments/${id}/archive`, { method: "POST" }),
  adminUnarchiveEstablishment: (id: string) => request(`/admin/establishments/${id}/unarchive`, { method: "POST" }),
  adminRequestWithdrawal: (id: string) => request(`/admin/establishments/${id}/withdraw-request`, { method: "POST" }),
  adminApproveWithdrawal: (id: string) => request(`/admin/establishments/${id}/withdraw`, { method: "POST" }),
  adminVerifyOwnerIdentity: (ownerId: string) =>
    request(`/admin/directory/owners/${ownerId}/verify-identity`, { method: "POST" }),
  requestAccountDeletion: () => request("/me/deletion-request", { method: "POST" }),
  bookingContractUrl: (id: string) => apiUrl(`/bookings/${id}/contract`),
  createReview: (payload: { bookingId: string; rating: number; body: string }) =>
    request<{ id: string; status: string }>("/reviews", { method: "POST", body: JSON.stringify(payload) }),
  clientInvitationDetails: (id: string, token: string) =>
    request<ClientInvitationDetails>(`/public/client-invitations/${encodeURIComponent(id)}/details`, { method: "POST", body: JSON.stringify({ token }) }),
  decideClientInvitation: (id: string, token: string, accept: boolean, confirmed?: { firstName: string; lastName: string; phone: string }) =>
    request<{ ok: true; status: "ACCEPTED" | "REFUSED"; bookingId?: string }>(`/public/client-invitations/${encodeURIComponent(id)}/decision`, {
      method: "POST",
      body: JSON.stringify({ token, accept, ...(accept ? confirmed : {}) })
    }),
  adminClientInvitations: () =>
    request<Array<{ id: string; status: string; email: string; firstName: string; lastName: string; startDate: string; endDate: string; expiresAt: string }>>("/admin/client-invitations"),
  publicDecisionDetails: (id: string, token: string, kind: "price" | "extension") =>
    request<DecisionDetails>(`/public/bookings/${encodeURIComponent(id)}/decision-details`, { method: "POST", body: JSON.stringify({ token, kind }) }),
  decideBookingExtension: (id: string, accept: boolean, expected: ExpectedProposal) =>
    request(`/bookings/${id}/extension-decision`, { method: "POST", body: JSON.stringify({ accept, expected }) }),
  decideBookingPrice: (id: string, accept: boolean, expected: ExpectedProposal) =>
    request<{ ok: true; priceProposalStatus: "ACCEPTED" | "REFUSED" }>(`/bookings/${id}/price-decision`, {
      method: "POST",
      body: JSON.stringify({ accept, expected })
    }),
  decidePublicBookingPrice: (id: string, token: string, accept: boolean, expected: ExpectedProposal) =>
    request<{ ok: true; priceProposalStatus: "ACCEPTED" | "REFUSED" }>(`/public/bookings/${id}/price-decision`, {
      method: "POST",
      body: JSON.stringify({ token, accept, expected })
    }),
  decidePublicBookingExtension: (id: string, token: string, accept: boolean, expected: ExpectedProposal) =>
    request<{ ok: true; extensionProposalStatus: "ACCEPTED" | "REFUSED" }>(`/public/bookings/${id}/extension-decision`, {
      method: "POST",
      body: JSON.stringify({ token, accept, expected })
    }),
  reportListing: (establishmentId: string, reason: string) =>
    request<{ id: string }>(`/public/establishments/${establishmentId}/report`, {
      method: "POST",
      body: JSON.stringify({ reason })
    }),
  reportUser: (userId: string, reason: string) =>
    request<{ id: string }>(`/reports/users/${userId}`, { method: "POST", body: JSON.stringify({ reason }) }),
  adminPendingReviews: (pages = 1) =>
    requestPages<{ id: string; rating: number; body: string; establishment: { name: string }; author: { email: string } }>("/admin/reviews", pages),
  adminPublishedReviews: (pages = 1) =>
    requestPages<{ id: string; rating: number; body: string; ownerReply: string | null; establishment: { name: string } }>("/admin/reviews/published", pages),
  adminModerateReview: (id: string, status: "PUBLISHED" | "REJECTED") =>
    request(`/admin/reviews/${id}/moderate`, { method: "POST", body: JSON.stringify({ status }) }),
  adminReplyReview: (id: string, reply: string) =>
    request(`/admin/reviews/${id}/reply`, { method: "POST", body: JSON.stringify({ reply }) }),
  adminListingReports: () =>
    request<Array<{ id: string; reason: string; ownerContactedAt: string | null; establishment: { name: string } }>>(
      "/admin/listing-reports"
    ),
  adminMarkListingContacted: (id: string) => request(`/admin/listing-reports/${id}/contacted`, { method: "POST" }),
  adminHideReportedListing: (id: string) => request(`/admin/listing-reports/${id}/hide`, { method: "POST" }),
  adminUserReports: () =>
    request<
      Array<{
        id: string;
        reason: string;
        reported: { id: string; email: string; profileName: string | null; blockedAt: string | null };
      }>
    >("/admin/user-reports"),
  adminBlockUser: (id: string) => request(`/admin/users/${id}/block`, { method: "POST" }),
  adminDeletionRequests: () =>
    request<Array<{ id: string; email: string; profileName: string | null; deletionRequestedAt: string }>>(
      "/admin/deletion-requests"
    ),
  adminCompleteDeletion: (id: string) => request(`/admin/users/${id}/delete-data`, { method: "POST" }),
  adminMarkOwnerSubscriptionPaid: (ownerId: string, year?: number) =>
    request<{ year: number; status: string; paymentEnabled: false }>(`/admin/owners/${ownerId}/subscription/paid`, {
      method: "POST",
      body: JSON.stringify(year ? { year } : {})
    }),
  adminProposeBookingPrice: (id: string, payload: { proposedPriceCents: number; message: string }) =>
    request(`/admin/bookings/${id}/price-proposal`, { method: "POST", body: JSON.stringify(payload) }),
  adminSaveChargeRegularization: (
    establishmentId: string,
    tenantId: string,
    payload: { year: number; chargesDueCents: number; chargesPaidCents: number; notes?: string }
  ) =>
    request(`/admin/establishments/${establishmentId}/tenants/${tenantId}/charges`, {
      method: "PUT",
      body: JSON.stringify(payload)
    }),
  adminDeleteEstablishment: (id: string) => request<{ ok: true }>(`/admin/establishments/${id}`, { method: "DELETE" }),
  adminActivateEstablishment: (id: string) =>
    request<{ ok: true; id: string }>(`/admin/establishments/${id}/activate`, { method: "POST" }),
  adminCreateMonthlyTenant: (establishmentId: string, payload: { name: string; email?: string; phone?: string }) =>
    request<{ id: string; name: string; email: string | null; phone: string | null }>(`/admin/establishments/${establishmentId}/tenants`, {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  adminDeleteMonthlyTenant: (establishmentId: string, tenantId: string) =>
    request(`/admin/establishments/${establishmentId}/tenants/${tenantId}`, { method: "DELETE" }),
  adminTenantFile: (establishmentId: string, tenantId: string) =>
    request<{
      tenant: {
        id: string;
        name: string;
        firstName: string;
        lastName: string;
        email: string | null;
        phone: string | null;
        formerAddress: string | null;
        visaNumber: string | null;
        nationality: string | null;
        birthDate: string;
        leaseStart: string;
      };
      months: Array<{
        month: string;
        status: "paid" | "partial" | "unpaid";
        dueCents: number;
        receivedCents: number;
        balanceCents: number;
        receiptId: string | null;
      }>;
    }>(`/admin/establishments/${establishmentId}/tenants/${tenantId}`),
  adminUpdateMonthlyTenant: (
    establishmentId: string,
    tenantId: string,
    payload: {
      firstName: string;
      lastName: string;
      formerAddress: string;
      phone: string;
      email: string;
      visaNumber: string;
      nationality: string;
      birthDate: string;
      leaseStart: string;
    }
  ) => request(`/admin/establishments/${establishmentId}/tenants/${tenantId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminResendReceipt: (establishmentId: string, tenantId: string, receiptId: string) =>
    request<{ ok: true; to: string; owners?: string[] }>(`/admin/establishments/${establishmentId}/tenants/${tenantId}/receipts/${receiptId}/send`, {
      method: "POST"
    }),
  adminDirectory: (pages = 1, q = "") => requestDirectory(pages, q),
  adminUpdateDirectoryOwner: (ownerId: string, payload: DirectoryOwnerPayload) =>
    request<DirectoryPayload>(`/admin/directory/owners/${ownerId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminSaveOwnerSignature: (ownerId: string, png: string) =>
    request<{ hasSignature: true }>(`/admin/directory/owners/${ownerId}/signature`, { method: "PUT", body: JSON.stringify({ png }) }),
  adminClearOwnerSignature: (ownerId: string) =>
    request<{ hasSignature: false }>(`/admin/directory/owners/${ownerId}/signature`, { method: "DELETE" }),
  adminUpdateDirectoryTenant: (tenantId: string, payload: DirectoryTenantPayload) =>
    request<DirectoryPayload>(`/admin/directory/tenants/${tenantId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminCreateManager: (payload: { email: string; profileName: string; phone: string; establishmentIds: string[] }) =>
    request<DirectoryPayload>("/admin/managers", { method: "POST", body: JSON.stringify(payload) }),
  adminAssignManager: (managerId: string, establishmentIds: string[]) =>
    request<DirectoryPayload>(`/admin/managers/${managerId}/establishments`, {
      method: "PUT",
      body: JSON.stringify({ establishmentIds })
    }),
  adminCreateDirectoryOwner: (payload: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    address: string;
    isCompany: boolean;
    companyName: string;
    account: { email: string; profileName: string; phone: string; role: AppRole; password: string } | null;
  }) => request<DirectoryPayload>("/admin/directory/owners", { method: "POST", body: JSON.stringify(payload) }),
  adminCreateDirectoryTenant: (payload: {
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    establishmentId: string;
    leaseStart: string;
    account: { email: string; profileName: string; phone: string; role: AppRole; password: string } | null;
  }) => request<DirectoryPayload>("/admin/directory/tenants", { method: "POST", body: JSON.stringify(payload) }),
  adminCreateDirectoryAccount: (
    kind: "owners" | "tenants",
    id: string,
    payload: { email: string; profileName: string; phone: string; role: AppRole; password: string }
  ) => request<DirectoryPayload>(`/admin/directory/${kind}/${id}/account`, { method: "POST", body: JSON.stringify(payload) }),
  adminSendDirectoryConfirmation: (kind: "owners" | "tenants", id: string, password: string) =>
    request<{ ok: true; to: string }>(`/admin/directory/${kind}/${id}/confirmation`, {
      method: "POST",
      body: JSON.stringify({ password })
    }),
  adminOwners: () =>
    request<
      Array<{
        id: string;
        firstName: string;
        lastName: string;
        email: string | null;
        phone: string | null;
        establishments: Array<{ id: string; name: string }>;
      }>
    >("/admin/owners"),
  adminCreateOwner: (payload: { firstName: string; lastName: string; email?: string; phone?: string }) =>
    request<{ id: string; firstName: string; lastName: string; email: string | null; phone: string | null }>("/admin/owners", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  adminUpdateOwner: (ownerId: string, payload: { firstName: string; lastName: string; email: string; phone: string }) =>
    request(`/admin/owners/${ownerId}`, { method: "PATCH", body: JSON.stringify(payload) }),
  adminDeleteOwner: (ownerId: string) => request(`/admin/owners/${ownerId}`, { method: "DELETE" }),
  adminAttachOwner: (establishmentId: string, ownerId: string) =>
    request(`/admin/establishments/${establishmentId}/owners`, { method: "POST", body: JSON.stringify({ ownerId }) }),
  adminDetachOwner: (establishmentId: string, ownerId: string) =>
    request(`/admin/establishments/${establishmentId}/owners/${ownerId}`, { method: "DELETE" }),
  adminPreviewMonthlyQuittance: (payload: {
    establishmentId?: string;
    tenantId: string;
    tenantEmail: string;
    bailleurName: string;
    bailleurAddress: string;
    bailleurPhone: string;
    bailleurEmail: string;
    tenantName: string;
    logement: string;
    periodFrom: string;
    periodTo: string;
    rentCents: number;
    chargesCents: number;
    receivedCents: number;
    paymentDate: string;
    paymentMethod: string;
    place: string;
    issueDate: string;
    feeLines: Array<{ label: string; priceCents: number }>;
    splitByTenant?: boolean;
    occupants?: Array<{
      tenantId: string;
      tenantName: string;
      tenantEmail: string;
      phone?: string;
      rentCents?: number;
      chargesCents?: number;
      receivedCents?: number;
    }>;
  }) => requestBlob("/admin/establishments/monthly-quittance/preview", { method: "POST", body: JSON.stringify(payload) }),
  adminSendMonthlyQuittance: (payload: {
    establishmentId?: string;
    tenantId: string;
    tenantEmail: string;
    bailleurName: string;
    bailleurAddress: string;
    bailleurPhone: string;
    bailleurEmail: string;
    tenantName: string;
    logement: string;
    periodFrom: string;
    periodTo: string;
    rentCents: number;
    chargesCents: number;
    receivedCents: number;
    paymentDate: string;
    paymentMethod: string;
    place: string;
    issueDate: string;
    feeLines: Array<{ label: string; priceCents: number }>;
    splitByTenant?: boolean;
    occupants?: Array<{
      tenantId: string;
      tenantName: string;
      tenantEmail: string;
      phone?: string;
      rentCents?: number;
      chargesCents?: number;
      receivedCents?: number;
    }>;
  }, files: File[] = []) => postForm<{ ok: true; to: string; owners?: string[] }>("/admin/establishments/monthly-quittance", payload, files),

  chatConversation: () => request<ChatConversation | ChatConversation[]>("/chat/conversation"),
  chatAdminUnread: () => request<{ count: number }>("/chat/admin-unread"),
  chatMessages: (conversationId: string, before?: string) =>
    request<ChatMessage[]>(`/chat/messages/${conversationId}${before ? `?before=${encodeURIComponent(before)}` : ""}`),
  chatSend: (conversationId: string, body: string) =>
    request<ChatMessage>(`/chat/messages/${conversationId}`, { method: "POST", body: JSON.stringify({ body }) })
};

