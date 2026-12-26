import { DEFAULT_I18N_CONFIG, DEFAULT_SIDEBAR_PREFS, type OperatorLaunchContext, type SiteI18nConfig, type AuthUser, type FactRecord, type InstalledSectorState, type ModuleManifest, type SectorCatalogItem, type SidebarPrefs, type SidebarUrgentAlerts } from "@sektor/core";
import {
  ClipboardList,
  ExternalLink,
  Eye,
  FileText,
  Images,
  LayoutDashboard,
  LogOut,
  Menu,
  Newspaper,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  SearchCheck,
  Sparkles,
  Store,
  type LucideIcon,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ComponentType, type LazyExoticComponent } from "react";
import { api, errorMessage } from "../lib/api";
import { AdminContext, type AdminContextValue, type SiteBrand } from "../lib/context";
import { toast } from "../lib/dialog";
import { pageUrl } from "../lib/format";
import { Link, navigate, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { ThemeSwitcher } from "../themes/ThemeSwitcher";
import { ICON_MAP, NamedIcon } from "../ui/icons";
import { Badge, cx, Empty, ErrorState, IconButton, Skeleton } from "../ui/kit";
import { CommandPalette } from "./CommandPalette";
import { ModuleBoundary } from "./ModuleBoundary";
const FrictionSheet = lazy(() => import("../../sectors/next-pass/AdminPanel").then((m) => ({ default: m.FileSheet })));

const BUILT_IN: Record<string, LazyExoticComponent<ComponentType>> = {
  dashboard: lazy(() => import("../modules/Dashboard")),
  pages: lazy(() => import("../modules/Pages")),
  media: lazy(() => import("../modules/Media")),
  blog: lazy(() => import("../modules/Blog")),
  settings: lazy(() => import("../modules/Settings")),
  agent: lazy(() => import("../modules/AgentHub")),
  agents: lazy(() => import("../modules/AgentHub").then((m) => ({ default: m.LegacyAgentRedirect }))),
  operator: lazy(() => import("../modules/AgentHub").then((m) => ({ default: m.LegacyAgentRedirect }))),
  seo: lazy(() => import("../modules/Seo")),
};
const OperatorDrawer = lazy(() => import("../operator/OperatorDrawer"));
const CustomModule = lazy(() => import("../modules/CustomModule"));
const SectorsStorePage = lazy(() => import("../store/SectorsStorePage"));
const SectorDetailPage = lazy(() => import("../store/SectorDetailPage"));
const InstalledSectorPage = lazy(() => import("../store/InstalledSectorPage"));

interface CoreNavItem {
  id: string;
  label: string;
  href: string;
  icon: LucideIcon;
  badge?: string | number;
}

const CORE_NAV_BASE: CoreNavItem[] = [
  { id: "dashboard", label: "Dashboard", href: "/admin", icon: LayoutDashboard },
  // One Agent entry (Chat, MCP & API Keys, Flight Recorder). Its id stays "agents" so saved sidebar order and the
  // built-in module toggle keep working.
  { id: "agents", label: "Agent", href: "/admin/agent", icon: Sparkles },
  { id: "pages", label: "Pages", href: "/admin/pages", icon: FileText },
  { id: "media", label: "Media", href: "/admin/media", icon: Images },
  { id: "blog", label: "Blog", href: "/admin/blog", icon: Newspaper },
  { id: "seo", label: "SEO", href: "/admin/seo", icon: SearchCheck },
  { id: "store", label: "Sectors Store", href: "/admin/store", icon: Store },
  { id: "settings", label: "Settings", href: "/admin/settings", icon: Settings },
];

const FOLD_KEY = "sektor.sidebar.folded";
const readFold = () => {
  try {
    return localStorage.getItem(FOLD_KEY) === "1";
  } catch {
    return false;
  }
};

type Health = { state: "unknown" | "ok" | "bad" | "offline"; count: number };

function ModuleLoading() {
  return (
    <div role="status" className="grid gap-4">
      <span className="sr-only">Loading</span>
      <Skeleton className="h-10 w-56" />
      <div className="grid gap-4 md:grid-cols-3">
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}

function resolveSiteBrand(facts: FactRecord[] | undefined, overviewSiteName: string | null): SiteBrand {
  const map = new Map<string, string>();
  for (const f of facts ?? []) {
    if (typeof f.value === "string" && f.value.trim()) map.set(f.key, f.value.trim());
  }
  const name = map.get("site_name") || map.get("productName") || overviewSiteName || "Sektor";
  const rawLogo = map.get("logo_media_id") || map.get("logo_url") || "";
  let logoUrl: string | null = null;
  if (rawLogo) {
    logoUrl = rawLogo.startsWith("/") || /^https?:\/\//i.test(rawLogo) ? rawLogo : `/media/${encodeURIComponent(rawLogo)}`;
  }
  return { name, logoUrl };
}

interface NavEntry { id: string; label: string; href: string; icon?: LucideIcon; iconName?: string; group: "core" | "sectors" }

/** Applies the saved order; unknown ids keep their default position after the ordered ones. */
function ordered(entries: NavEntry[], order: string[]): NavEntry[] {
  const rank = new Map(order.map((id, index) => [id, index]));
  return [...entries].sort((a, b) => (rank.get(a.id) ?? 1000 + entries.indexOf(a)) - (rank.get(b.id) ?? 1000 + entries.indexOf(b)));
}

function Nav({
  modules,
  installedSectors,
  active,
  folded,
  inDrawer,
  onPick,
  prefs,
  onReorder,
  urgent,
}: {
  modules: ModuleManifest[];
  installedSectors: InstalledSectorState[];
  active: string;
  folded: boolean;
  inDrawer: boolean;
  onPick?: () => void;
  prefs: SidebarPrefs;
  onReorder: (order: string[]) => void;
  urgent: SidebarUrgentAlerts | null;
}) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const disabledBuiltIns = new Set(modules.filter((m) => m.builtIn && !m.enabled).map((m) => m.slug));
  const sectorSlugs = new Set(installedSectors.map((s) => s.slug));
  const hidden = new Set(prefs.hidden);
  const all: NavEntry[] = [
    ...CORE_NAV_BASE.filter((item) => !disabledBuiltIns.has(item.id)).map((item) => ({ id: item.id, label: item.label, href: item.href, icon: item.icon, group: "core" as const })),
    ...installedSectors.filter((s) => !s.archived && s.enabled && s.pinned).map((s) => ({ id: `sector/${s.slug}`, label: s.manifest.name, href: `/admin/sector/${s.slug}`, iconName: s.manifest.icon, group: "sectors" as const })),
    ...modules.filter((m) => !m.builtIn && m.enabled && !sectorSlugs.has(m.slug)).map((m) => ({ id: `m/${m.slug}`, label: m.label, href: `/admin/m/${m.slug}`, iconName: m.icon, group: "sectors" as const })),
  ].filter((entry) => !hidden.has(entry.id));
  const sorted = ordered(all, prefs.order);
  const ids = sorted.map((entry) => entry.id);

  const move = (id: string, target: string) => {
    if (id === target) return;
    const next = ids.filter((x) => x !== id);
    next.splice(next.indexOf(target) + (ids.indexOf(id) < ids.indexOf(target) ? 1 : 0), 0, id);
    onReorder(next);
  };
  const nudge = (id: string, delta: number) => {
    const index = ids.indexOf(id);
    const group = sorted[index]?.group;
    const target = sorted[index + delta];
    if (!target || target.group !== group) return;
    move(id, target.id);
  };

  const linkClass = (current: boolean) =>
    cx(
      "flex items-center gap-3 rounded-lg px-2.5 text-[0.8125rem] font-medium transition-colors",
      inDrawer ? "min-h-11" : "h-9 pointer-coarse:min-h-11",
      folded && "justify-center px-0",
      current ? "adm-nav-active" : "text-soft hover:bg-raised hover:text-ink",
    );

  const renderGroup = (group: NavEntry["group"]) => {
    const items = sorted.filter((entry) => entry.group === group);
    return (
      <ul className="grid gap-0.5" data-testid={`nav-group-${group}`}>
        {items.map((entry) => {
          const current = active === entry.id || (entry.id.startsWith("sector/") && active === `m/${entry.id.slice(7)}`);
          const count = urgent?.byNav[entry.id] ?? 0;
          const Icon = entry.icon;
          const testId = entry.id.startsWith("sector/") ? `nav-sector-${entry.id.slice(7)}` : entry.id.startsWith("m/") ? `nav-${entry.id.slice(2)}` : `nav-${entry.id}`;
          return (
            <li
              key={entry.id}
              draggable={!inDrawer}
              data-nav-id={entry.id}
              onDragStart={(event) => { setDragging(entry.id); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", entry.id); }}
              onDragOver={(event) => { if (dragging && sorted.find((x) => x.id === dragging)?.group === group) { event.preventDefault(); setOver(entry.id); } }}
              onDragLeave={() => setOver((o) => (o === entry.id ? null : o))}
              onDrop={(event) => { event.preventDefault(); if (dragging) move(dragging, entry.id); setDragging(null); setOver(null); }}
              onDragEnd={() => { setDragging(null); setOver(null); }}
              className={cx("rounded-lg", over === entry.id && dragging !== entry.id && "outline outline-1 outline-accent", dragging === entry.id && "opacity-50")}
            >
              <Link
                href={entry.href}
                onClick={onPick}
                data-testid={testId}
                aria-current={current ? "page" : undefined}
                title={folded ? entry.label : undefined}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                onKeyDown={(event) => {
                  if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                  event.preventDefault();
                  nudge(entry.id, event.key === "ArrowUp" ? -1 : 1);
                }}
                className={linkClass(current)}
              >
                <span className="relative shrink-0">
                  {Icon ? <Icon size={17} strokeWidth={1.85} className={current ? "text-accent" : "text-dim"} aria-hidden /> : <NamedIcon name={entry.iconName ?? "Box"} size={17} className={current ? "text-accent" : "text-dim"} />}
                  {count > 0 && folded && <span className="absolute -top-1 -right-1 size-2 rounded-full bg-bad" aria-hidden />}
                </span>
                <span className={cx("min-w-0 flex-1 truncate", folded && "sr-only")}>{entry.label}</span>
                {count > 0 && (
                  <span data-testid={`urgent-${entry.id}`} className={cx("num rounded-full bg-bad px-1.5 py-px text-2xs font-semibold text-white", folded && "sr-only")} aria-label={`${count} urgent`}>
                    {count}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    );
  };

  const hasSectors = sorted.some((entry) => entry.group === "sectors");
  return (
    <nav aria-label="Primary navigation" className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 py-4">
      <div className="mb-5">
        <p className={cx("mb-1.5 px-2.5 text-2xs font-semibold tracking-wider text-dim uppercase", folded && "sr-only")}>Workspace</p>
        {renderGroup("core")}
      </div>
      <div className="mb-5" data-testid="nav-installed-sectors">
        <p className={cx("mb-1.5 px-2.5 text-2xs font-semibold tracking-wider text-dim uppercase", folded && "sr-only")}>Sectors</p>
        {hasSectors ? renderGroup("sectors") : !folded && (
          <Link href="/admin/store" onClick={onPick} className="flex min-h-9 items-center justify-between gap-2 rounded-lg border border-dashed border-line px-2.5 py-2 text-xs text-dim transition-colors hover:border-edge hover:text-ink">
            <span>Browse Sectors Store</span>
            <span aria-hidden>→</span>
          </Link>
        )}
      </div>
      {!folded && !inDrawer && <p className="px-2.5 text-2xs leading-4 text-dim">Drag items, or Alt + arrow keys, to reorder.</p>}
    </nav>
  );
}

function Account({
  me,
  appVersion,
  folded,
  onSignOut,
}: {
  me: AuthUser;
  appVersion: string;
  folded: boolean;
  onSignOut: () => void;
}) {
  const signOut = async () => {
    try {
      await api("POST /api/auth/logout");
      onSignOut();
    } catch (error) {
      toast(errorMessage(error), "warn");
    }
  };
  return (
    <div className={cx("flex items-center gap-2.5 border-t border-line p-3", folded && "flex-col")}>
      <span
        className="grid size-8 shrink-0 place-items-center rounded-lg border border-line bg-raised text-xs font-semibold text-ink"
        aria-hidden
      >
        {me.name.slice(0, 1).toUpperCase()}
      </span>
      <div className={cx("min-w-0 flex-1", folded && "sr-only")}>
        <p className="flex items-center gap-1.5 truncate text-[0.8125rem] font-medium text-ink">
          <span className="truncate">{me.name}</span>
          <span className="rounded bg-raised px-1.5 py-px text-2xs text-dim capitalize">{me.role}</span>
        </p>
        <p className="num truncate text-2xs text-dim">v{appVersion}</p>
      </div>
      <IconButton label="Sign out" icon={LogOut} onClick={() => void signOut()} />
    </div>
  );
}

export function Shell({ me, onSignOut }: { me: AuthUser; onSignOut: () => void }) {
  const route = useRoute();
  const modules = useApi("GET /api/modules");
  const registry = useApi("GET /api/sectors/registry");
  const facts = useApi("GET /api/settings/facts");
  const [foldPreference, setFoldPreference] = useState(readFold);
  const [focusMode, setFocusModeState] = useState(false);
  const [focusFold, setFocusFold] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [friction, setFriction] = useState(false);
  const [palette, setPalette] = useState(false);
  const [health, setHealth] = useState<Health>({ state: "unknown", count: 0 });
  const [overviewSiteName, setOverviewSiteName] = useState<string | null>(null);
  const [logoBroken, setLogoBroken] = useState(false);
  const [prefs, setPrefs] = useState<SidebarPrefs>(DEFAULT_SIDEBAR_PREFS);
  const [urgent, setUrgent] = useState<SidebarUrgentAlerts | null>(null);
  const [operator, setOperator] = useState<{ open: boolean; launch: OperatorLaunchContext | null }>({ open: false, launch: null });
  const [i18n, setI18n] = useState<SiteI18nConfig>(DEFAULT_I18N_CONFIG);
  const reloadI18n = useCallback(() => { api("GET /api/settings/i18n").then(setI18n, () => {}); }, []);
  useEffect(reloadI18n, [reloadI18n]);
  const openOperator = useCallback((launch?: OperatorLaunchContext) => setOperator({ open: true, launch: launch ?? null }), []);

  useEffect(() => {
    api("GET /api/settings/sidebar").then(setPrefs).catch(() => {});
  }, []);
  const reorder = useCallback((order: string[]) => {
    setPrefs((prev) => {
      const next = { ...prev, order };
      api("PUT /api/settings/sidebar", { body: next }).catch((error: unknown) => toast(`Order not saved: ${errorMessage(error)}`, "warn"));
      return next;
    });
  }, []);

  const folded = focusMode ? focusFold : foldPreference;
  const toggleFold = () => {
    if (focusMode) return setFocusFold(!focusFold);
    setFoldPreference(!foldPreference);
    try {
      localStorage.setItem(FOLD_KEY, foldPreference ? "0" : "1");
    } catch {
      // Ignore storage error.
    }
  };
  const setFocusMode = useCallback((on: boolean) => {
    setFocusModeState(on);
    setFocusFold(true);
  }, []);

  const reloadStatus = useCallback(() => {
    // Only the light alerts endpoint is polled; the heavy overview loads when the Dashboard is open.
    api("GET /api/alerts/urgent").then(
      (data) => {
        setUrgent(data);
        setHealth({ state: data.alertCount > 0 ? "bad" : "ok", count: data.alertCount });
        if (data.siteName) setOverviewSiteName(data.siteName);
      },
      () => { setUrgent(null); setHealth({ state: "offline", count: 0 }); },
    );
  }, []);

  useEffect(() => {
    reloadStatus();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") reloadStatus();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [reloadStatus]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPalette((open) => !open);
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "j") {
        event.preventDefault();
        setOperator((prev) => ({ open: !prev.open, launch: null }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const list = modules.data;
  const sectors: SectorCatalogItem[] = registry.data?.sectors ?? [];
  const installedSectors: InstalledSectorState[] = registry.data?.installed ?? [];
  const registrySource = registry.data?.source ?? "bundled";
  const appVersion = registry.data?.appVersion ?? "2.4.0";
  const nextPass = installedSectors.some((s) => s.slug === "next-pass" && s.enabled && !s.archived);

  const siteBrand = useMemo(() => resolveSiteBrand(facts.data, overviewSiteName), [facts.data, overviewSiteName]);
  useEffect(() => {
    setLogoBroken(false);
  }, [siteBrand.logoUrl]);

  const first = route.segments[0] ?? "dashboard";
  const second = route.segments[1] ?? "";
  const isStore = first === "store";
  const isStoreDetail = isStore && Boolean(second);
  const isSectorRoute = first === "sector" || first === "module";
  const isLegacyCustom = first === "m";
  const legacyMatchesSector = isLegacyCustom && installedSectors.some((s) => s.slug === second && !s.archived);

  const active = isStore
    ? "store"
    : isSectorRoute
      ? `sector/${second}`
      : isLegacyCustom
        ? `m/${second}`
        : first === "agent" || first === "operator" ? "agents" : first;

  const currentModule = list?.find((mod) =>
    isLegacyCustom ? !mod.builtIn && mod.slug === second : mod.builtIn && mod.slug === first,
  );
  const currentSector = sectors.find((s) => s.slug === second);

  const title = isStoreDetail
    ? (currentSector?.name ?? "Sector Details")
    : isStore
      ? "Sectors Store"
      : isSectorRoute || legacyMatchesSector
        ? (currentSector?.name ?? second)
        : (currentModule?.label ?? "Admin");

  useEffect(() => {
    document.title = `${title} | ${siteBrand.name} admin`;
  }, [title, siteBrand.name]);

  const { reload, set } = modules;
  const { reload: reloadSectors } = registry;
  const context = useMemo<AdminContextValue>(
    () => ({
      me,
      modules: list ?? [],
      reloadModules: reload,
      setModules: set,
      sectors,
      installedSectors,
      registrySource,
      appVersion,
      reloadSectors,
      siteBrand,
      canEdit: me.role !== "viewer",
      isOwner: me.role === "owner",
      reloadStatus,
      openPalette: () => setPalette(true),
      setFocusMode,
      openOperator,
      i18n,
      reloadI18n,
    }),
    [me, list, reload, set, sectors, installedSectors, registrySource, appVersion, reloadSectors, siteBrand, reloadStatus, setFocusMode, openOperator, i18n, reloadI18n],
  );

  const Screen = isStoreDetail
    ? SectorDetailPage
    : isStore
      ? SectorsStorePage
      : isSectorRoute || legacyMatchesSector
        ? InstalledSectorPage
        : isLegacyCustom
          ? CustomModule
          : BUILT_IN[first];

  const statusText = { unknown: "Checking", ok: "Nominal", bad: `${health.count} open`, offline: "Offline" }[health.state];
  const statusColor = { unknown: "bg-dim", ok: "bg-ok", bad: "bg-bad", offline: "bg-warn" }[health.state];
  const pageSlug = first === "pages" ? second : first === "blog" && second ? `blog/${second}` : undefined;

  const sidebar = (inDrawer: boolean) => {
    const slim = folded && !inDrawer;
    return (
      <>
        <div className={cx("flex h-14 shrink-0 items-center gap-2.5 border-b border-line px-4", slim && "justify-center px-0")}>
          <Link
            href="/admin"
            className={cx("flex min-w-0 flex-1 items-center gap-2.5 font-display text-base font-bold tracking-[-0.03em] text-ink", slim && "sr-only")}
            onClick={() => setDrawer(false)}
          >
            {siteBrand.logoUrl && !logoBroken ? (
              <img
                src={siteBrand.logoUrl}
                alt=""
                className="size-6 shrink-0 rounded-md object-contain"
                onError={() => setLogoBroken(true)}
              />
            ) : (
              <span
                className="grid size-6 shrink-0 place-items-center rounded-md bg-accent text-xs font-bold text-accent-ink"
                aria-hidden
              >
                {siteBrand.name.slice(0, 1).toUpperCase()}
              </span>
            )}
            <span className="truncate">{siteBrand.name}</span>
          </Link>
          {!inDrawer && (
            <IconButton
              label={slim ? "Expand sidebar" : "Collapse sidebar"}
              icon={slim ? PanelLeftOpen : PanelLeftClose}
              onClick={toggleFold}
            />
          )}
        </div>
        {list ? (
          <Nav
            modules={list}
            installedSectors={installedSectors}
            active={active}
            folded={slim}
            inDrawer={inDrawer}
            onPick={() => setDrawer(false)}
            prefs={prefs}
            onReorder={reorder}
            urgent={urgent}
          />
        ) : (
          <div className="grid flex-1 content-start gap-2 p-3">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-9" />
            ))}
          </div>
        )}
        <Account me={me} appVersion={appVersion} folded={slim} onSignOut={onSignOut} />
      </>
    );
  };

  return (
    <AdminContext.Provider value={context}>
      <a
        href="#screen"
        className="sr-only z-50 rounded-lg bg-accent px-4 py-2 text-accent-ink focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <div className="flex min-h-dvh">
        <aside
          data-testid="sidebar"
          className={cx(
            "sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-line bg-side transition-[width] duration-200 lg:flex",
            folded ? "w-16" : "w-60",
          )}
        >
          {sidebar(false)}
        </aside>
        {drawer && <DrawerNav onClose={() => setDrawer(false)}>{sidebar(true)}</DrawerNav>}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center gap-2 border-b border-line bg-canvas px-3 sm:px-5">
            <IconButton
              label="Open menu"
              icon={Menu}
              className="min-h-11 min-w-11 lg:hidden"
              onClick={() => setDrawer(true)}
              aria-expanded={drawer}
            />
            <p className="min-w-0 truncate text-[0.8125rem] font-medium text-soft lg:hidden">{title}</p>
            <button
              type="button"
              onClick={() => setPalette(true)}
              className="well mr-auto hidden h-9 w-full max-w-xs items-center gap-2.5 px-3 text-[0.8125rem] text-dim transition-colors hover:border-edge hover:text-soft lg:flex"
            >
              <Search size={15} aria-hidden />
              <span className="flex-1 text-left">Search or jump to</span>
              <kbd className="num rounded border border-line px-1.5 text-2xs">Ctrl K</kbd>
            </button>
            <span className="flex-1 lg:hidden" />
            <IconButton label="Search" icon={Search} className="min-h-11 min-w-11 lg:hidden" onClick={() => setPalette(true)} />
            {me.role === "viewer" && (
              <Badge tone="warn" icon={Eye}>
                <span data-testid="readonly-badge">Read-only</span>
              </Badge>
            )}
            {me.role !== "viewer" && first !== "agent" && (
              <button type="button" data-testid="open-operator" onClick={() => openOperator()} className="btn btn-plain btn-sm max-lg:min-h-11" aria-keyshortcuts="Control+J Meta+J">
                <span className="text-accent" aria-hidden>✦</span><span className="hidden sm:inline">Agent</span>
              </button>
            )}
            {nextPass && <IconButton label="Report friction" icon={ClipboardList} testId="report-friction" className="max-lg:min-h-11 max-lg:min-w-11" onClick={() => setFriction(true)} />}
            <span className="contents max-sm:hidden"><ThemeSwitcher /></span>
            <Link href="/admin" className="chip hidden sm:inline-flex" aria-label={`Site status: ${statusText}`}>
              <span className="relative flex size-2" aria-hidden>
                {health.state !== "unknown" && (
                  <span
                    className={cx("absolute inset-0 rounded-full opacity-60 motion-safe:animate-ping", statusColor)}
                    style={{ animationDuration: "2.4s" }}
                  />
                )}
                <span className={cx("relative size-2 rounded-full", statusColor)} />
              </span>
              <span className="num">{statusText}</span>
            </Link>
            <a
              href={pageSlug ? pageUrl(pageSlug) : "/"}
              target="_blank"
              rel="noopener"
              className="btn btn-plain btn-sm max-lg:min-h-11 max-lg:min-w-11"
              aria-label="View site"
            >
              <ExternalLink size={14} aria-hidden />
              <span className="hidden sm:inline">View site</span>
            </a>
          </header>
          <main
            id="screen"
            tabIndex={-1}
            className={cx(
              "min-w-0 flex-1 outline-none",
              !focusMode && "mx-auto w-full max-w-[100rem] px-4 py-6 sm:px-6 lg:px-8 lg:py-8",
              !focusMode && "max-lg:pb-[calc(5rem+env(safe-area-inset-bottom))]",
            )}
          >
            {modules.error && !list ? (
              <ErrorState message={modules.error.message} onRetry={() => void modules.reload()} />
            ) : !list ? (
              <ModuleLoading />
            ) : !Screen || (isLegacyCustom && !legacyMatchesSector && !currentModule) ? (
              <Empty
                icon={ICON_MAP.CircleHelp ?? Search}
                title="This screen doesn't exist"
                body="It may have been removed or renamed."
              >
                <Link href="/admin" className="btn btn-plain">
                  Go to the dashboard
                </Link>
              </Empty>
            ) : currentModule && !currentModule.enabled && !isStore && !isSectorRoute ? (
              <Empty
                icon={ICON_MAP.CircleHelp ?? Search}
                title={`${currentModule.label} is turned off`}
                body="Turn it on in Settings to use it."
              >
                <Link href="/admin/settings/modules" className="btn btn-plain">
                  Open module settings
                </Link>
              </Empty>
            ) : (
              <ModuleBoundary key={`${active}-${second}`}>
                <Suspense fallback={<ModuleLoading />}>
                  <Screen />
                </Suspense>
              </ModuleBoundary>
            )}
          </main>
          {!focusMode && (
            <nav aria-label="Quick" data-testid="bottom-tabs" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-canvas pb-[env(safe-area-inset-bottom)] lg:hidden">
              {([
                { href: "/admin", label: "Home", icon: LayoutDashboard, on: first === "dashboard" },
                { href: "/admin/pages", label: "Pages", icon: FileText, on: first === "pages" },
                ...(me.role !== "viewer" ? [{ href: "/admin/agent", label: "Agent", icon: Sparkles, on: first === "agent" }] : [{ href: "/admin/media", label: "Media", icon: Images, on: first === "media" }]),
                nextPass ? { href: "/admin/sector/next-pass", label: "Backlog", icon: ClipboardList, on: first === "sector" && second === "next-pass" } : { href: "/admin/blog", label: "Blog", icon: Newspaper, on: first === "blog" },
              ] as { href: string; label: string; icon: LucideIcon; on: boolean }[]).map((tab) => (
                <Link key={tab.href} href={tab.href} className={cx("flex min-h-14 flex-col items-center justify-center gap-0.5 text-2xs", tab.on ? "text-accent" : "text-soft")} aria-current={tab.on ? "page" : undefined}>
                  <tab.icon size={18} aria-hidden />{tab.label}
                </Link>
              ))}
              <button type="button" className="flex min-h-14 flex-col items-center justify-center gap-0.5 text-2xs text-soft" onClick={() => setDrawer(true)}><Menu size={18} aria-hidden />More</button>
            </nav>
          )}
        </div>
      </div>
      {friction && (
        <Suspense fallback={null}>
          <FrictionSheet onClose={() => setFriction(false)} onDone={(id) => { setFriction(false); toast(`Filed ${id}. Thanks.`); }} />
        </Suspense>
      )}
      {operator.open && (
        <Suspense fallback={null}>
          <OperatorDrawer launch={operator.launch} onClose={() => setOperator({ open: false, launch: null })} />
        </Suspense>
      )}
      {palette && (
        <CommandPalette
          onClose={() => setPalette(false)}
          onGo={(href) => {
            setPalette(false);
            void navigate(href);
          }}
        />
      )}
    </AdminContext.Provider>
  );
}

function DrawerNav({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const open = useCallback((node: HTMLDialogElement | null) => {
    if (node && !node.open) node.showModal();
  }, []);
  return (
    <dialog
      ref={open}
      aria-label="Menu"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="anim-right m-0 h-dvh max-h-none w-[min(18rem,85vw)] max-w-none border-0 border-r border-line bg-side p-0 text-ink lg:hidden"
    >
      <div className="flex h-full flex-col" data-testid="sidebar-drawer">
        {children}
      </div>
    </dialog>
  );
}
