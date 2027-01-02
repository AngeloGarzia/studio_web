import React from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./lib/auth";
import { api } from "./lib/api";
import { LanguageSelector } from "./components/LanguageSelector";
import { useLocale } from "./lib/locale";
import { resetPageMeta } from "./lib/pageMeta";
import { isAdminRole, isManagerRole, isMonthlyBackofficeRole } from "./lib/roles";

import { HomePage } from "./pages/HomePage";
import { InfosPratiquesPage } from "./pages/InfosPratiquesPage";
import { PortfolioPage } from "./pages/PortfolioPage";
import { LoginPage } from "./pages/LoginPage";
import { ChoosePasswordPage } from "./pages/ChoosePasswordPage";
import { RegisterPage } from "./pages/RegisterPage";
import { ClientBookingsPage } from "./pages/ClientBookingsPage";
import { PriceDecisionPage } from "./pages/PriceDecisionPage";
import { ClientInvitationPage } from "./pages/ClientInvitationPage";
import { installFocusTrap } from "./lib/focusTrap";

const ChatPage = React.lazy(() => import("./pages/ChatPage").then((mod) => ({ default: mod.ChatPage })));
const AdminCalendarPage = React.lazy(() =>
  import("./pages/admin/AdminCalendarPage").then((mod) => ({ default: mod.AdminCalendarPage }))
);
const AdminPortfolioPage = React.lazy(() =>
  import("./pages/admin/AdminPortfolioPage").then((mod) => ({ default: mod.AdminPortfolioPage }))
);
const AdminSettingsPage = React.lazy(() =>
  import("./pages/admin/AdminSettingsPage").then((mod) => ({ default: mod.AdminSettingsPage }))
);
const AdminAccessLogsPage = React.lazy(() =>
  import("./pages/admin/AdminAccessLogsPage").then((mod) => ({ default: mod.AdminAccessLogsPage }))
);
const AdminQuittancePage = React.lazy(() =>
  import("./pages/admin/AdminQuittancePage").then((mod) => ({ default: mod.AdminQuittancePage }))
);
const AdminEstablishmentsPage = React.lazy(() =>
  import("./pages/admin/AdminEstablishmentsPage").then((mod) => ({ default: mod.AdminEstablishmentsPage }))
);
const AdminUsersPage = React.lazy(() =>
  import("./pages/admin/AdminUsersPage").then((mod) => ({ default: mod.AdminUsersPage }))
);
const AdminTenantsPage = React.lazy(() =>
  import("./pages/admin/AdminTenantsPage").then((mod) => ({ default: mod.AdminTenantsPage }))
);

function PageFallback() {
  const { t } = useLocale();
  return <div className="sdg-hero">{t("loading")}</div>;
}

function AttentionMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg" aria-hidden>
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M9.401 3.003c1.155-2 4.043-2 5.197 0l7.355 12.748c1.154 2-.577 4.5-2.598 4.5H4.644c-2.021 0-3.752-2.5-2.598-4.5L9.401 3.003zM12 8.25a.75.75 0 00-.75.75v3.75a.75.75 0 001.5 0V9a.75.75 0 00-.75-.75zm0 8.25a.75.75 0 100-1.5.75.75 0 000 1.5z"
      />
    </svg>
  );
}

function LogoMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 120 120" xmlns="http://www.w3.org/2000/svg" aria-hidden>
      <g stroke="#f59e0b" strokeWidth="7" strokeLinecap="round">
        <path d="M60 2v10M28 12l6 8M92 12l-6 8M12 38h11M97 38h11" />
      </g>
      <path d="M60 22c14 20 30 36 30 55a30 30 0 1 1-60 0c0-19 16-35 30-55Z" fill="#0e7490" />
      <circle cx="60" cy="58" r="11" fill="#fbbf24" />
      <path
        d="M40 88 60 71l20 17"
        fill="none"
        stroke="#ffffff"
        strokeWidth="8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M46 100c5-4 9-4 14 0s9 4 14 0"
        fill="none"
        stroke="#ffffff"
        strokeWidth="6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function BurgerIcon({ open }: { open: boolean }) {
  if (open) {
    return (
      <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
      </svg>
    );
  }
  return (
    <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
      <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  );
}

type MainMenuItem = {
  key: string;
  label: string;
  hint?: string;
  active?: boolean;
  badge?: boolean;
  onSelect: () => void;
};

type MainMenuGroup = {
  key: string;
  label: string;
  badge?: boolean;
  items: MainMenuItem[];
};

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`sdg-main-menu-chevron${open ? " sdg-main-menu-chevron-open" : ""}`}
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden
    >
      <path
        fillRule="evenodd"
        d="M5.23 7.21a.75.75 0 0 1 1.06.02L10 11.17l3.71-3.94a.75.75 0 1 1 1.08 1.04l-4.25 4.5a.75.75 0 0 1-1.08 0l-4.25-4.5a.75.75 0 0 1 .02-1.06Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function MainMenuItemButton({
  item,
  variant,
  onDone
}: {
  item: MainMenuItem;
  variant: "desktop" | "mobile";
  onDone: () => void;
}) {
  return (
    <button
      type="button"
      role={variant === "desktop" ? "menuitem" : undefined}
      className={`sdg-main-menu-item sdg-main-menu-item-${variant}${item.active ? " sdg-main-menu-item-active" : ""}`}
      aria-current={item.active ? "page" : undefined}
      onClick={() => {
        onDone();
        item.onSelect();
      }}
    >
      <span className="sdg-main-menu-item-label">
        {item.label}
        {item.badge ? <AttentionMark className="sdg-main-menu-item-badge" /> : null}
      </span>
      {item.hint ? <span className="sdg-main-menu-item-hint">{item.hint}</span> : null}
    </button>
  );
}

function DesktopMainMenu({ groups, ariaLabel }: { groups: MainMenuGroup[]; ariaLabel: string }) {
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  const rootRef = React.useRef<HTMLElement | null>(null);
  const buttonRefs = React.useRef(new Map<string, HTMLButtonElement>());
  const panelRefs = React.useRef(new Map<string, HTMLDivElement>());

  React.useEffect(() => {
    if (!openKey) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpenKey(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpenKey(null);
        buttonRefs.current.get(openKey)?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [openKey]);

  const focusItem = (groupKey: string, index: number) => {
    const items = panelRefs.current.get(groupKey)?.querySelectorAll<HTMLButtonElement>("[role='menuitem']");
    if (!items || items.length === 0) return;
    items[Math.max(0, Math.min(index, items.length - 1))]?.focus();
  };

  return (
    <nav ref={rootRef} className="sdg-site-nav" aria-label={ariaLabel} onMouseLeave={() => setOpenKey(null)}>
      {groups.map((group) => {
        const open = openKey === group.key;
        const active = group.items.some((item) => item.active);
        return (
          <div
            key={group.key}
            className="sdg-main-menu-group"
            onMouseEnter={() => setOpenKey(group.key)}
          >
            <button
              ref={(node) => {
                if (node) buttonRefs.current.set(group.key, node);
                else buttonRefs.current.delete(group.key);
              }}
              type="button"
              className={`sdg-site-nav-link sdg-main-menu-btn${active ? " sdg-site-nav-link-active" : ""}`}
              aria-haspopup="true"
              aria-expanded={open}
              aria-controls={`sdg-main-menu-${group.key}`}
              onClick={() => setOpenKey(open ? null : group.key)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setOpenKey(group.key);
                  window.setTimeout(() => focusItem(group.key, 0), 0);
                }
              }}
            >
              {group.label}
              {group.badge ? <AttentionMark className="sdg-main-menu-item-badge" /> : null}
              <ChevronIcon open={open} />
            </button>
            {open ? (
              <div
                ref={(node) => {
                  if (node) panelRefs.current.set(group.key, node);
                  else panelRefs.current.delete(group.key);
                }}
                id={`sdg-main-menu-${group.key}`}
                className="sdg-main-menu-panel"
                role="menu"
                aria-label={group.label}
                onKeyDown={(event) => {
                  const items = Array.from(
                    event.currentTarget.querySelectorAll<HTMLButtonElement>("[role='menuitem']")
                  );
                  const index = items.indexOf(document.activeElement as HTMLButtonElement);
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    focusItem(group.key, index + 1 >= items.length ? 0 : index + 1);
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    focusItem(group.key, index <= 0 ? items.length - 1 : index - 1);
                  } else if (event.key === "Home") {
                    event.preventDefault();
                    focusItem(group.key, 0);
                  } else if (event.key === "End") {
                    event.preventDefault();
                    focusItem(group.key, items.length - 1);
                  } else if (event.key === "Tab") {
                    setOpenKey(null);
                  }
                }}
              >
                {group.items.map((item) => (
                  <MainMenuItemButton key={item.key} item={item} variant="desktop" onDone={() => setOpenKey(null)} />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}

function MobileMainMenu({ groups, onDone }: { groups: MainMenuGroup[]; onDone: () => void }) {
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  return (
    <div className="sdg-mobile-main-menu">
      {groups.map((group) => {
        const open = openKey === group.key;
        const active = group.items.some((item) => item.active);
        return (
          <div key={group.key} className="sdg-mobile-main-menu-group">
            <button
              type="button"
              className={`sdg-nav-link sdg-mobile-main-menu-btn${active ? " sdg-nav-link-active" : ""}`}
              aria-expanded={open}
              aria-controls={`sdg-mobile-menu-${group.key}`}
              onClick={() => setOpenKey(open ? null : group.key)}
            >
              <span className="sdg-main-menu-item-label">
                {group.label}
                {group.badge ? <AttentionMark className="sdg-main-menu-item-badge" /> : null}
              </span>
              <ChevronIcon open={open} />
            </button>
            {open ? (
              <div id={`sdg-mobile-menu-${group.key}`} className="sdg-mobile-main-menu-items">
                {group.items.map((item) => (
                  <MainMenuItemButton key={item.key} item={item} variant="mobile" onDone={onDone} />
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  const { state, logout } = useAuth();
  const { locale, t } = useLocale();
  const location = useLocation();
  const navigate = useNavigate();
  const isManager = state.status === "authed" && isManagerRole(state.me.role);
  const publicUi =
    !location.pathname.startsWith("/admin") && !(isManager && location.pathname === "/chat");

  React.useEffect(() => {
    document.documentElement.lang = publicUi ? locale : "fr";
    if (!publicUi) return;
    if (location.pathname.startsWith("/logement/")) return;
    resetPageMeta();
  }, [publicUi, locale, location.pathname]);
  const [open, setOpen] = React.useState(false);
  const [mobileSheet, setMobileSheet] = React.useState<null | "plus" | "gestion">(null);
  const [burgerChatUnread, setBurgerChatUnread] = React.useState(false);
  const [activeEstablishment, setActiveEstablishment] = React.useState<string | null>(null);

  React.useEffect(() => {
    void api.publicPing().catch(() => {});
  }, []);

  React.useEffect(() => {
    if (state.status !== "authed" || !isManagerRole(state.me.role)) {
      setActiveEstablishment(null);
      return;
    }
    let cancelled = false;
    void api
      .adminEstablishments()
      .then((rows) => {
        if (!cancelled) setActiveEstablishment(rows.find((row) => row.active)?.name ?? null);
      })
      .catch(() => {
        if (!cancelled) setActiveEstablishment(null);
      });
    return () => {
      cancelled = true;
    };
  }, [state, location.key]);

  React.useEffect(() => {
    setOpen(false);
    setMobileSheet(null);
  }, [location.pathname]);

  React.useEffect(() => {
    if (state.status !== "authed" || !isManagerRole(state.me.role)) {
      setBurgerChatUnread(false);
      return;
    }
    let cancelled = false;
    const run = async () => {
      try {
        const unreadChat = await api.chatAdminUnread();
        if (cancelled) return;
        const n = Number((unreadChat as { count?: unknown }).count);
        setBurgerChatUnread(Number.isFinite(n) && n > 0);
      } catch {
        if (!cancelled) setBurgerChatUnread(false);
      }
    };
    void run();
    const intervalMs = location.pathname === "/chat" ? 4000 : 30000;
    const iv = window.setInterval(run, intervalMs);
    const onFocus = () => void run();
    window.addEventListener("focus", onFocus);

    const bounceTimers: number[] = [];
    if (location.pathname === "/chat") {
      bounceTimers.push(window.setTimeout(() => void run(), 350), window.setTimeout(() => void run(), 1100));
    }

    return () => {
      cancelled = true;
      window.clearInterval(iv);
      window.removeEventListener("focus", onFocus);
      for (const t of bounceTimers) window.clearTimeout(t);
    };
  }, [state, location.pathname]);

  React.useEffect(() => {
    if (!open && !mobileSheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setMobileSheet(null);
      }
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, mobileSheet]);

  const showBurgerAttention =
    burgerChatUnread && state.status === "authed" && isManagerRole(state.me.role) && !open;

  const burgerAttentionTitle = burgerChatUnread ? (publicUi ? t("nav.unread") : "Attention — message client non lu") : "";

  const burgerAria = open
    ? publicUi
      ? t("nav.closeMenu")
      : "Fermer le menu"
    : showBurgerAttention
      ? publicUi
        ? t("nav.openMenuUnread")
        : "Ouvrir le menu — message client non lu"
      : publicUi
        ? t("nav.openMenu")
        : "Ouvrir le menu";

  const greetFirstName =
    state.status === "authed"
      ? (() => {
          const profile = state.me.profileName?.trim();
          const raw = profile ? (profile.split(/\s+/)[0] ?? "") : (state.me.email.split("@")[0] ?? "");
          const first = raw.split(/[._-]/)[0] ?? "";
          return first
            ? first.charAt(0).toLocaleUpperCase("fr-FR") + first.slice(1).toLocaleLowerCase("fr-FR")
            : null;
        })()
      : null;

  const goCatalog = () => {
    navigate("/", { state: { catalogTick: Date.now() } });
  };

  const goHomeSection = (hash: string) => {
    navigate({ pathname: "/", hash }, { state: { catalogTick: Date.now() } });
    setOpen(false);
  };

  const goHowItWorks = () => {
    goHomeSection("comment-ca-marche");
  };

  const proposeLodging = () => {
    setMobileSheet(null);
    if (isManager) navigate("/admin/etablissements#nouveau");
    else navigate("/connexion", { state: { next: "/admin/etablissements#nouveau" } });
  };

  const isClient = state.status === "authed" && state.me.role === "CLIENT";
  const tabActive = (to: string) =>
    to === "/" ? location.pathname === "/" : location.pathname === to || location.pathname.startsWith(`${to}/`);
  const mobileTab = (
    label: string,
    icon: TabIconName,
    active: boolean,
    onClick: () => void,
    badge = false
  ) => (
    <button
      key={label}
      type="button"
      className={`sdg-nav-tab${active ? " sdg-nav-tab-active" : ""}`}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
    >
      <span className="sdg-nav-tab-icon">
        <TabIcon name={icon} />
        {badge ? <AttentionMark className="sdg-nav-tab-badge" /> : null}
      </span>
      <span className="sdg-nav-tab-label">{label}</span>
    </button>
  );
  const goTab = (to: string) => () => {
    setMobileSheet(null);
    if (to === "/") goCatalog();
    else navigate(to);
  };
  const sheetLink = (to: string, label: string) => (
    <NavLinkItem key={to} to={to} onNavigate={() => setMobileSheet(null)}>
      {label}
    </NavLinkItem>
  );

  const navLabel = (key: Parameters<typeof t>[0], french: string) => (publicUi ? t(key) : french);
  const homeSectionActive = (hash: string) => location.pathname === "/" && location.hash === `#${hash}`;
  const pathActive = (to: string) => location.pathname === to || location.pathname.startsWith(`${to}/`);
  const goPath = (to: string) => () => navigate(to);
  const authed = state.status === "authed";
  const monthlyBackoffice = authed && isMonthlyBackofficeRole(state.me.role);

  const mainMenuGroups: MainMenuGroup[] = [
    {
      key: "locataire",
      label: navLabel("nav.tenant", "Locataire"),
      items: [
        {
          key: "lodgings",
          label: navLabel("nav.lodgings", "Nos logements"),
          hint: navLabel("nav.hintLodgings", "Recherche par dates et voyageurs"),
          active: homeSectionActive("sdg-catalog"),
          onSelect: () => goHomeSection("sdg-catalog")
        },
        {
          key: "map",
          label: navLabel("nav.mapLodgings", "Carte des logements"),
          active: homeSectionActive("sdg-carte"),
          onSelect: () => goHomeSection("sdg-carte")
        },
        {
          key: "monthly",
          label: navLabel("home.monthlyTitle", "Locations au mois"),
          hint: navLabel("nav.hintMonthly", "Rubrique séparée du catalogue saisonnier"),
          active: homeSectionActive("sdg-monthly-title"),
          onSelect: () => goHomeSection("sdg-monthly-title")
        },
        {
          key: "how-tenant",
          label: navLabel("nav.how", "Comment ça marche"),
          hint: navLabel("nav.hintHowTenant", "Mise en relation directe, sans frais locataire"),
          active: homeSectionActive("comment-ca-marche"),
          onSelect: goHowItWorks
        }
      ]
    },
    {
      key: "decouvrir",
      label: navLabel("nav.discover", "Découvrir"),
      items: [
        {
          key: "balaruc-thau",
          label: navLabel("nav.discoverBalaruc", "Balaruc et l’étang de Thau"),
          onSelect: () => goHomeSection("sdg-carte")
        },
        {
          key: "spa-info",
          label: navLabel("nav.infos", "Infos curistes"),
          active: pathActive("/infos-pratiques"),
          onSelect: goPath("/infos-pratiques")
        },
        {
          key: "practical-info",
          label: navLabel("nav.practical", "Infos pratiques"),
          onSelect: goPath("/infos-pratiques")
        },
        {
          key: "portfolio",
          label: navLabel("nav.portfolio", "Portfolio"),
          active: pathActive("/portfolio"),
          onSelect: goPath("/portfolio")
        }
      ]
    },
    {
      key: "proprietaires",
      label: navLabel("nav.owners", "Propriétaires"),
      items: [
        {
          key: "propose",
          label: navLabel("nav.propose", "Proposer mon bien"),
          hint: navLabel("nav.hintPropose", "Gratuit en 2027"),
          onSelect: proposeLodging
        },
        {
          key: "how-owner",
          label: navLabel("nav.how", "Comment ça marche"),
          hint: navLabel("nav.hintHowOwner", "Validation, calendrier et contrat"),
          onSelect: goHowItWorks
        },
        {
          key: "my-properties",
          label: navLabel("nav.myProperties", "Mes biens et calendrier"),
          active: pathActive("/admin/etablissements") || pathActive("/admin/calendrier"),
          onSelect: isManager
            ? goPath("/admin/etablissements")
            : () => navigate("/connexion", { state: { next: "/admin/etablissements" } })
        },
        ...(monthlyBackoffice
          ? [
              {
                key: "rental-management",
                label: navLabel("nav.rentalManagement", "Gestion locative"),
                hint: navLabel("nav.hintManagement", "Quittances et locataires au mois"),
                active: pathActive("/admin/locataires") || pathActive("/admin/quittance"),
                onSelect: goPath("/admin/locataires")
              }
            ]
          : [])
      ]
    },
    {
      key: "mon-espace",
      label: navLabel("nav.mySpace", "Mon espace"),
      badge: showBurgerAttention,
      items: authed
        ? [
            {
              key: "messages",
              label: navLabel("nav.messages", "Messages"),
              active: pathActive("/chat"),
              badge: showBurgerAttention,
              onSelect: goPath("/chat")
            },
            ...(isClient
              ? [
                  {
                    key: "bookings",
                    label: navLabel("nav.bookings", "Mes réservations"),
                    active: pathActive("/mon-compte"),
                    onSelect: goPath("/mon-compte")
                  }
                ]
              : []),
            {
              key: "account",
              label: navLabel("nav.account", "Mon compte"),
              active: !isClient && pathActive("/mon-compte"),
              onSelect: goPath("/mon-compte")
            },
            {
              key: "logout",
              label: navLabel("nav.logout", "Déconnexion"),
              onSelect: () => void logout()
            }
          ]
        : [
            {
              key: "login",
              label: navLabel("nav.loginShort", "Connexion"),
              active: pathActive("/connexion"),
              onSelect: goPath("/connexion")
            },
            {
              key: "register",
              label: navLabel("nav.register", "Inscription"),
              active: pathActive("/inscription"),
              onSelect: goPath("/inscription")
            }
          ]
    }
  ];

  return (
    <div className="sdg-bg min-h-dvh">
      <header className="sdg-site-header">
        <div className="sdg-site-header-inner">
          {isManager && !open ? (
            <button
              type="button"
              className="sdg-nav-burger sdg-site-admin-burger"
              aria-label={burgerAria}
              aria-expanded={false}
              onClick={() => setOpen(true)}
            >
              {showBurgerAttention ? (
                <span
                  className="sdg-burger-attention-blink pointer-events-none absolute right-0.5 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-amber-500 text-white shadow-md ring-2 ring-white"
                  title={burgerAttentionTitle}
                >
                  <AttentionMark className="h-3 w-3" />
                </span>
              ) : null}
              <BurgerIcon open={false} />
            </button>
          ) : null}

          <Link className="sdg-site-brand" to="/" onClick={(event) => { event.preventDefault(); goCatalog(); }}>
            <LogoMark className="sdg-site-brand-mark" />
            <span className="min-w-0">
              <span className="sdg-site-brand-name">balaruc.fr</span>
              <span className="sdg-site-brand-city">Balaruc-les-Bains</span>
            </span>
          </Link>

          {greetFirstName ? (
            <span className="sdg-site-greeting">{publicUi ? t("nav.hello", { name: greetFirstName }) : `Bonjour, ${greetFirstName}`}</span>
          ) : !isManager ? (
            <button type="button" className="sdg-site-propose-mobile" onClick={proposeLodging}>
              {publicUi ? t("nav.propose") : "Proposer mon bien"}
            </button>
          ) : null}

          <DesktopMainMenu
            groups={mainMenuGroups}
            ariaLabel={publicUi ? t("nav.main") : "Navigation principale"}
          />

          {publicUi ? <LanguageSelector /> : null}

          <div className="sdg-site-actions">
            <button type="button" className="sdg-site-propose" onClick={proposeLodging}>
              {publicUi ? t("nav.propose") : "Proposer mon bien"}
            </button>
          </div>
        </div>
      </header>

      {open ? (
        <>
          <button
            type="button"
            className="fixed inset-0 z-[55] hidden bg-slate-900/35 md:block"
            aria-label={publicUi ? t("nav.closeMenu") : "Fermer le menu"}
            onClick={() => setOpen(false)}
          />
          <nav
            className="sdg-nav-drawer fixed left-0 top-0 z-[60] hidden h-full max-h-dvh w-[min(20rem,86vw)] flex-col overflow-y-auto md:flex"
            style={{
              paddingTop: "max(1rem, env(safe-area-inset-top, 0px))",
              paddingBottom: "max(1rem, env(safe-area-inset-bottom, 0px))"
            }}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
          >
            <div className="flex items-start justify-between gap-3 px-5 pb-4 pt-4">
              <div className="flex min-w-0 items-center gap-2 pt-1">
                <img src="/logo.svg" alt="" className="h-10 w-10 shrink-0" />
                <div className="min-w-0">
                  <div className="sdg-nav-brand min-w-0">balaruc.fr</div>
                  {activeEstablishment ? (
                    <div className="truncate text-xs font-semibold text-water-800">{activeEstablishment}</div>
                  ) : null}
                </div>
              </div>
              <button
                type="button"
                className="sdg-nav-burger shrink-0 !h-10 !w-10 !shadow-none"
                aria-label={publicUi ? t("nav.closeMenu") : "Fermer le menu"}
                onClick={() => setOpen(false)}
              >
                <BurgerIcon open />
              </button>
            </div>
            <div className="border-t border-slate-200 px-4 py-4">
              <div className="flex flex-col gap-0.5">
                <NavLinkItem to="/admin/etablissements" onNavigate={() => setOpen(false)}>
                  Établissements
                </NavLinkItem>
                <NavLinkItem to="/admin/utilisateurs" onNavigate={() => setOpen(false)}>
                  Utilisateurs
                </NavLinkItem>
                <NavLinkItem to="/admin/calendrier" onNavigate={() => setOpen(false)}>
                  Calendrier
                </NavLinkItem>
                {monthlyBackoffice ? (
                  <NavLinkItem to="/admin/quittance" onNavigate={() => setOpen(false)}>
                    Quittance
                  </NavLinkItem>
                ) : null}
                <NavLinkItem to="/admin/portfolio" onNavigate={() => setOpen(false)}>
                  Médias
                </NavLinkItem>
                {monthlyBackoffice ? (
                  <NavLinkItem to="/admin/locataires" onNavigate={() => setOpen(false)}>
                    Locataires
                  </NavLinkItem>
                ) : null}
                <NavLinkItem to="/chat" onNavigate={() => setOpen(false)} badge={showBurgerAttention}>
                  Messages
                </NavLinkItem>
                {state.status === "authed" && isAdminRole(state.me.role) ? (
                  <NavLinkItem to="/admin/acces" onNavigate={() => setOpen(false)}>
                    Logs d’accès
                  </NavLinkItem>
                ) : null}
                <NavLinkItem to="/admin/parametres" onNavigate={() => setOpen(false)}>
                  Paramètres
                </NavLinkItem>
                <NavLinkItem to="/" onNavigate={() => setOpen(false)} end>
                  Retour au site
                </NavLinkItem>
              </div>
            </div>
            <div className="sdg-nav-footer mt-auto px-4 py-4">
              <AuthActions state={state} onLogout={logout} onNavigate={() => setOpen(false)} />
            </div>
          </nav>
        </>
      ) : null}

      {mobileSheet ? (
        <>
          <button
            type="button"
            className="sdg-nav-sheet-overlay md:hidden"
            aria-label={publicUi ? t("nav.closeMenu") : "Fermer le menu"}
            onClick={() => setMobileSheet(null)}
          />
          <div className="sdg-nav-sheet md:hidden" role="dialog" aria-modal="true" aria-label={mobileSheet === "gestion" ? "Gestion" : publicUi ? t("nav.plus") : "Plus"}>
            <div className="sdg-nav-sheet-handle" aria-hidden />
            <div className="sdg-nav-sheet-title">{mobileSheet === "gestion" ? "Gestion" : publicUi ? t("nav.plus") : "Plus"}</div>
            <div className="flex flex-col gap-0.5">
              {mobileSheet === "gestion" ? (
                <>
                  {sheetLink("/admin/etablissements", "Établissements")}
                  {sheetLink("/admin/utilisateurs", "Utilisateurs")}
                  {sheetLink("/admin/calendrier", "Calendrier")}
                  {state.status === "authed" && isMonthlyBackofficeRole(state.me.role)
                    ? sheetLink("/admin/quittance", "Quittance")
                    : null}
                  {sheetLink("/admin/portfolio", "Médias")}
                  {state.status === "authed" && isMonthlyBackofficeRole(state.me.role)
                    ? sheetLink("/admin/locataires", "Locataires")
                    : null}
                  {state.status === "authed" && isAdminRole(state.me.role)
                    ? sheetLink("/admin/acces", "Logs d’accès")
                    : null}
                  {sheetLink("/admin/parametres", "Paramètres")}
                </>
              ) : (
                <MobileMainMenu groups={mainMenuGroups} onDone={() => setMobileSheet(null)} />
              )}
            </div>
          </div>
        </>
      ) : null}

      <nav className="sdg-nav-bottom md:hidden" aria-label="Navigation">
        <div className="sdg-nav-tabs">
          {mobileTab(publicUi ? t("nav.lodgingsTab") : "Logements", "home", tabActive("/"), goTab("/"))}
          {isManager
            ? mobileTab("Calendrier", "calendar", tabActive("/admin/calendrier"), goTab("/admin/calendrier"))
            : isClient
              ? mobileTab(publicUi ? t("nav.reservations") : "Réservations", "ticket", tabActive("/mon-compte"), goTab("/mon-compte"))
              : mobileTab(publicUi ? t("nav.infosShort") : "Infos", "info", tabActive("/infos-pratiques"), goTab("/infos-pratiques"))}
          {mobileTab(publicUi ? t("nav.messages") : "Messages", "chat", tabActive("/chat"), goTab("/chat"), showBurgerAttention)}
          {isManager
            ? mobileTab("Gestion", "grid", mobileSheet === "gestion" || location.pathname.startsWith("/admin/"), () =>
                setMobileSheet(mobileSheet === "gestion" ? null : "gestion")
              )
            : isClient
              ? null
              : mobileTab(publicUi ? t("nav.loginShort") : "Connexion", "user", tabActive("/connexion"), goTab("/connexion"))}
          {mobileTab(publicUi ? t("nav.plus") : "Plus", "menu", mobileSheet === "plus", () =>
            setMobileSheet(mobileSheet === "plus" ? null : "plus")
          )}
        </div>
      </nav>

      <div className="sdg-shell-main">
        {activeEstablishment && location.pathname !== "/" ? (
          <div className="sdg-est-banner border-b border-water-100 bg-white/80 px-4 py-2 text-center text-sm font-semibold text-water-900">
            Établissement : {activeEstablishment}
          </div>
        ) : null}
        {children}
      </div>
    </div>
  );
}

type TabIconName = "home" | "info" | "chat" | "user" | "menu" | "calendar" | "grid" | "ticket";

const TAB_ICON_PATHS: Record<TabIconName, string> = {
  home: "M3 10.5 12 3l9 7.5V21a1 1 0 0 1-1 1h-5v-7h-6v7H4a1 1 0 0 1-1-1Z",
  info: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm1 15h-2v-6h2Zm0-8h-2V7h2Z",
  chat: "M4 3h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H8l-5 4V4a1 1 0 0 1 1-1Z",
  user: "M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-5 0-9 2.5-9 6v2h18v-2c0-3.5-4-6-9-6Z",
  menu: "M4 6h16v2H4Zm0 5h16v2H4Zm0 5h16v2H4Z",
  calendar: "M7 2v3H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2V2h-2v3H9V2Zm12 8v10H5V10Z",
  grid: "M4 4h7v7H4Zm9 0h7v7h-7ZM4 13h7v7H4Zm9 0h7v7h-7Z",
  ticket: "M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v1a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-1a3 3 0 0 0 0-6Z"
};

function TabIcon({ name }: { name: TabIconName }) {
  return (
    <svg className="h-6 w-6" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d={TAB_ICON_PATHS[name]} />
    </svg>
  );
}

function NavLinkItem({
  to,
  onNavigate,
  children,
  end,
  badge
}: {
  to: string;
  onNavigate: () => void;
  children: React.ReactNode;
  end?: boolean;
  badge?: boolean;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const active = end
    ? location.pathname === to
    : location.pathname === to || location.pathname.startsWith(`${to}/`);
  return (
    <Link
      className={`sdg-nav-link${active ? " sdg-nav-link-active" : ""}`}
      to={to}
      onClick={(event) => {
        onNavigate();
        if (to !== "/") return;
        event.preventDefault();
        navigate("/", { state: { catalogTick: Date.now() } });
      }}
      aria-current={active ? "page" : undefined}
    >
      <span className="inline-flex items-center gap-1.5">
        {children}
        {badge ? <AttentionMark className="h-3.5 w-3.5 shrink-0 text-amber-500" /> : null}
      </span>
    </Link>
  );
}

function AuthActions({
  state,
  onLogout,
  onNavigate,
  layout = "stack"
}: {
  state: ReturnType<typeof useAuth>["state"];
  onLogout: () => Promise<void>;
  onNavigate: () => void;
  layout?: "stack" | "bar";
}) {
  const { t } = useLocale();
  const location = useLocation();
  const publicUi = !location.pathname.startsWith("/admin");
  if (layout === "bar") {
    if (state.status === "authed") {
      return (
        <button type="button" className="sdg-nav-link sdg-nav-bar-btn" onClick={() => void onLogout()}>
          {publicUi ? t("nav.logout") : "Déconnexion"}
        </button>
      );
    }
    return (
      <>
        <Link className="sdg-nav-link" to="/connexion" onClick={onNavigate}>
          {publicUi ? t("nav.loginShort") : "Connexion"}
        </Link>
      </>
    );
  }

  if (state.status === "authed") {
    return (
      <div className="flex flex-col gap-3">
        <div className="sdg-nav-user">{state.me.email}</div>
        <button type="button" className="sdg-btn-soft w-full" onClick={() => void onLogout()}>
          {publicUi ? t("nav.logout") : "Déconnexion"}
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Link className="sdg-btn-primary w-full" to="/connexion" onClick={onNavigate}>
        {publicUi ? t("nav.loginShort") : "Connexion"}
      </Link>
    </div>
  );
}

function ToLogin() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to="/connexion" replace state={{ next: pathname + search + hash }} />;
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { state } = useAuth();
  if (state.status === "loading") return <PageFallback />;
  if (state.status === "anon") return <ToLogin />;
  return <>{children}</>;
}

function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { state } = useAuth();
  if (state.status === "loading") return <PageFallback />;
  if (state.status !== "authed") return <ToLogin />;
  if (!isManagerRole(state.me.role)) return <Navigate to="/" replace />;
  return <React.Suspense fallback={<PageFallback />}>{children}</React.Suspense>;
}

function RequireSuperAdmin({ children }: { children: React.ReactNode }) {
  const { state } = useAuth();
  if (state.status === "loading") return <PageFallback />;
  if (state.status !== "authed") return <ToLogin />;
  if (!isAdminRole(state.me.role)) return <Navigate to="/" replace />;
  return <React.Suspense fallback={<PageFallback />}>{children}</React.Suspense>;
}

function RequireMonthlyBackoffice({ children }: { children: React.ReactNode }) {
  const { state } = useAuth();
  if (state.status === "loading") return <PageFallback />;
  if (state.status !== "authed") return <ToLogin />;
  if (!isMonthlyBackofficeRole(state.me.role)) return <Navigate to="/" replace />;
  return <React.Suspense fallback={<PageFallback />}>{children}</React.Suspense>;
}

export function App() {
  React.useEffect(() => installFocusTrap(), []);
  return (
    <AuthProvider>
      <Shell>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/logement/:slug" element={<HomePage />} />
          <Route path="/infos-pratiques" element={<InfosPratiquesPage />} />
          <Route path="/portfolio" element={<PortfolioPage />} />
          <Route path="/connexion" element={<LoginPage />} />
          <Route path="/choisir-mot-de-passe" element={<ChoosePasswordPage />} />
          <Route path="/decision-prix" element={<PriceDecisionPage />} />
          <Route path="/decision-prolongation" element={<PriceDecisionPage extension />} />
          <Route path="/invitation-client" element={<ClientInvitationPage />} />
          <Route path="/inscription" element={<RegisterPage />} />

          <Route
            path="/mon-compte"
            element={
              <RequireAuth>
                <ClientBookingsPage />
              </RequireAuth>
            }
          />
          <Route
            path="/chat"
            element={
              <RequireAuth>
                <React.Suspense fallback={<PageFallback />}>
                  <ChatPage />
                </React.Suspense>
              </RequireAuth>
            }
          />

          <Route
            path="/admin/etablissements"
            element={
              <RequireAdmin>
                <AdminEstablishmentsPage />
              </RequireAdmin>
            }
          />
          <Route
            path="/admin/utilisateurs"
            element={
              <RequireAdmin>
                <AdminUsersPage />
              </RequireAdmin>
            }
          />
          <Route
            path="/admin/calendrier"
            element={
              <RequireAdmin>
                <AdminCalendarPage />
              </RequireAdmin>
            }
          />
          <Route
            path="/admin/quittance"
            element={
              <RequireMonthlyBackoffice>
                <AdminQuittancePage />
              </RequireMonthlyBackoffice>
            }
          />
          <Route
            path="/admin/portfolio"
            element={
              <RequireAdmin>
                <AdminPortfolioPage />
              </RequireAdmin>
            }
          />
          <Route
            path="/admin/locataires"
            element={
              <RequireMonthlyBackoffice>
                <AdminTenantsPage />
              </RequireMonthlyBackoffice>
            }
          />
          <Route
            path="/admin/messages"
            element={
              <RequireAdmin>
                <Navigate to="/chat" replace />
              </RequireAdmin>
            }
          />
          <Route
            path="/admin/acces"
            element={
              <RequireSuperAdmin>
                <AdminAccessLogsPage />
              </RequireSuperAdmin>
            }
          />
          <Route
            path="/admin/parametres"
            element={
              <RequireAdmin>
                <AdminSettingsPage />
              </RequireAdmin>
            }
          />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Shell>
    </AuthProvider>
  );
}

