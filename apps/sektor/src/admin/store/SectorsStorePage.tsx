import type { SectorCatalogItem, SectorCategory } from "@sektor/core";
import { ArrowRight, Check, Code2, ExternalLink, Plus, ShieldCheck, Sparkles, Store, Trash2, Zap } from "lucide-react";
import { useMemo, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useAdmin } from "../lib/context";
import { confirmDialog, toast } from "../lib/dialog";
import { plural } from "../lib/format";
import { Link, navigate } from "../lib/router";
import { NamedIcon } from "../ui/icons";
import { Badge, Button, cx, Empty, PageHeader, SearchInput, Segmented } from "../ui/kit";
import { HeroStoreBackdrop, SectorBannerArt } from "./SectorArtwork";

const CATEGORY_LABELS: Record<"all" | SectorCategory, string> = {
  all: "All",
  commerce: "Commerce",
  "lead-gen": "Lead Gen",
  location: "Location",
  content: "Content",
  seo: "SEO",
  operations: "Operations",
};

const STORE_CATEGORIES: ("all" | SectorCategory)[] = ["all", "commerce", "lead-gen", "location", "content", "seo"];

export function categoryLabel(category: SectorCategory): string {
  return CATEGORY_LABELS[category] ?? category;
}

export default function SectorsStorePage() {
  const { sectors, installedSectors, registrySource, canEdit, reloadSectors, reloadModules } = useAdmin();
  const [tab, setTab] = useState<"store" | "installed">("store");
  const [category, setCategory] = useState<"all" | SectorCategory>("all");
  const [query, setQuery] = useState("");
  const [busySlug, setBusySlug] = useState<string | null>(null);

  const featured = useMemo(
    () => sectors.find((s) => s.slug === "product-catalogue") ?? sectors.find((s) => s.featured) ?? sectors[0] ?? null,
    [sectors],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sectors.filter((s) => {
      if (category !== "all" && s.category !== category) return false;
      if (!q) return true;
      return `${s.name} ${s.slug} ${s.tagline} ${s.tags.join(" ")} ${s.category}`.toLowerCase().includes(q);
    });
  }, [sectors, category, query]);

  const activeInstalled = useMemo(
    () => installedSectors.filter((s) => !s.archived),
    [installedSectors],
  );

  const countFor = (cat: "all" | SectorCategory) =>
    cat === "all" ? sectors.length : sectors.filter((s) => s.category === cat).length;

  const installSector = async (item: SectorCatalogItem) => {
    if (!canEdit) return;
    setBusySlug(item.slug);
    try {
      await api("POST /api/sectors/install/:slug", { params: { slug: item.slug }, body: { pinned: true } });
      await Promise.all([reloadSectors(), reloadModules()]);
      toast(`${item.name} installed and pinned to sidebar.`);
    } catch (error) {
      toast(errorMessage(error), "warn");
    } finally {
      setBusySlug(null);
    }
  };

  const togglePin = async (slug: string, pinned: boolean) => {
    if (!canEdit) return;
    setBusySlug(slug);
    try {
      await api("PATCH /api/sectors/install/:slug", { params: { slug }, body: { pinned } });
      await reloadSectors();
      toast(pinned ? "Pinned to sidebar." : "Unpinned from sidebar.");
    } catch (error) {
      toast(errorMessage(error), "warn");
    } finally {
      setBusySlug(null);
    }
  };

  const uninstallSector = async (slug: string, name: string) => {
    if (!canEdit) return;
    const ok = await confirmDialog({
      title: `Uninstall ${name}?`,
      body: "Records are soft-archived safely in D1 and restored automatically if you reinstall later.",
      confirmLabel: "Uninstall Sector",
      tone: "danger",
    });
    if (!ok) return;
    setBusySlug(slug);
    try {
      await api("DELETE /api/sectors/install/:slug", { params: { slug } });
      await Promise.all([reloadSectors(), reloadModules()]);
      toast(`${name} uninstalled (records archived).`);
    } catch (error) {
      toast(errorMessage(error), "warn");
    } finally {
      setBusySlug(null);
    }
  };

  return (
    <div className="grid gap-6" data-testid="sectors-store-page">
      <PageHeader
        title="Sectors Store"
        detail={
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>Stackable runtime &amp; code Sectors. Zero Worker redeploy for Tier 1.</span>
            <Badge tone="plain">{registrySource === "remote" ? "Live Registry" : "Bundled Registry"}</Badge>
          </span>
        }
      >
        <Segmented
          label="Store view"
          value={tab}
          onChange={setTab}
          options={[
            { value: "store", label: `Store (${sectors.length})`, testId: "store-tab-catalog" },
            { value: "installed", label: `Installed (${activeInstalled.length})`, testId: "store-tab-installed" },
          ]}
        />
      </PageHeader>

      {tab === "store" ? (
        <>
          {/* Filter controls */}
          <div className="flex flex-wrap items-center gap-3">
            <SearchInput value={query} onChange={setQuery} label="Search Sectors, tags, schemas" className="w-full sm:w-72" />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 py-0.5" role="group" aria-label="Filter by category">
              {STORE_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  aria-pressed={category === cat}
                  data-testid={`store-cat-${cat}`}
                  onClick={() => setCategory(cat)}
                  className="chip min-h-8 shrink-0 px-3"
                >
                  <span>{CATEGORY_LABELS[cat]}</span>
                  <span className="num opacity-70">{countFor(cat)}</span>
                </button>
              ))}
            </div>
          </div>

          {/* Split Featured Hero Banner */}
          {featured && category === "all" && !query.trim() && (
            <section
              aria-label="Featured Sector"
              data-testid="store-featured-hero"
              className="adm-backdrop relative overflow-hidden rounded-2xl border border-line"
              style={{ boxShadow: "var(--adm-shadow-card)" }}
            >
              <div className="grid items-center gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
                <div className="flex min-w-0 flex-col gap-4 p-5 sm:p-7 lg:p-8">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone="info" icon={Sparkles}>Featured Sector</Badge>
                    <Badge tone="ok" icon={Zap}>Instant Runtime · 0 ms redeploy</Badge>
                    {featured.verified && <Badge tone="plain" icon={ShieldCheck}>Verified</Badge>}
                  </div>
                  <div>
                    <h2 className="font-display text-2xl font-semibold tracking-tight text-ink sm:text-[1.75rem]">
                      {featured.name}
                    </h2>
                    <p className="mt-2 max-w-[54ch] text-sm leading-6 text-soft">
                      {featured.tagline}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {featured.tags.slice(0, 5).map((tag) => (
                      <span key={tag} className="chip text-2xs">{tag}</span>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5 pt-1">
                    {featured.installed ? (
                      <Link
                        href={`/admin/sector/${featured.slug}`}
                        className="btn btn-primary"
                        data-testid={`hero-open-${featured.slug}`}
                      >
                        <Check size={15} aria-hidden />
                        Open Sector
                      </Link>
                    ) : canEdit ? (
                      <Button
                        variant="primary"
                        icon={Plus}
                        busy={busySlug === featured.slug}
                        testId={`hero-install-${featured.slug}`}
                        onClick={() => void installSector(featured)}
                      >
                        Install
                      </Button>
                    ) : (
                      <Badge tone="plain">Read-only access</Badge>
                    )}
                    <Link
                      href={`/admin/store/${featured.slug}`}
                      className="btn btn-plain"
                      data-testid={`hero-detail-${featured.slug}`}
                    >
                      Open Store Page
                      <ArrowRight size={15} aria-hidden />
                    </Link>
                  </div>
                </div>
                <div className="border-t border-line/70 lg:border-t-0 lg:border-l">
                  <HeroStoreBackdrop className="h-52 w-full sm:h-64 lg:h-72" />
                </div>
              </div>
            </section>
          )}

          {/* Catalog Capsule Grid */}
          <section aria-label="Available Sectors">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="font-display text-base font-semibold tracking-tight text-ink">
                {category === "all" ? "All Sectors" : CATEGORY_LABELS[category]}
              </h2>
              <span className="num text-xs text-dim">{plural(filtered.length, "Sector")}</span>
            </div>

            {filtered.length === 0 ? (
              <Empty
                icon={Store}
                title="No Sectors match your filters"
                body="Try clearing your search or choosing another category."
              >
                <Button onClick={() => { setCategory("all"); setQuery(""); }}>Reset filters</Button>
              </Empty>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                {filtered.map((item) => {
                  const isInstalled = item.installed && !item.installedState?.archived;
                  const count = item.installedState?.recordCount ?? 0;
                  return (
                    <article
                      key={item.slug}
                      data-testid={`sector-card-${item.slug}`}
                      className="card card-link group relative flex min-w-0 flex-col overflow-hidden"
                    >
                      <div className="relative border-b border-line">
                        <SectorBannerArt slug={item.slug} category={item.category} tier={item.tier} className="aspect-[16/7] w-full" />
                        <div className="absolute top-2.5 left-2.5 flex flex-wrap gap-1.5">
                          <Badge tone={item.tier === "code" ? "info" : "plain"} icon={item.tier === "code" ? Code2 : Zap}>
                            {item.tier === "code" ? "Code Sector" : "Runtime"}
                          </Badge>
                          {isInstalled && <Badge tone="ok" icon={Check}>Installed</Badge>}
                        </div>
                      </div>

                      <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-4">
                        <div className="flex items-start gap-2.5">
                          <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-raised text-accent">
                            <NamedIcon name={item.icon} size={18} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <h3 className="flex items-center gap-1.5 truncate font-display text-[0.95rem] font-semibold text-ink">
                              <Link
                                href={`/admin/store/${item.slug}`}
                                className="truncate after:absolute after:inset-0 hover:text-accent"
                              >
                                {item.name}
                              </Link>
                              {item.verified && <ShieldCheck size={14} className="shrink-0 text-ok" aria-label="Verified" />}
                            </h3>
                            <p className="num truncate text-xs text-dim">
                              {categoryLabel(item.category)} · v{item.version}
                              {isInstalled ? ` · ${plural(count, "record")}` : ""}
                            </p>
                          </div>
                        </div>

                        <p className="line-clamp-2 text-[0.8125rem] leading-5 text-soft">{item.tagline}</p>

                        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3">
                          <div className="flex flex-wrap gap-1">
                            {item.tags.slice(0, 2).map((tag) => (
                              <span key={tag} className="rounded-md bg-raised px-2 py-0.5 text-2xs text-dim">
                                {tag}
                              </span>
                            ))}
                          </div>
                          <div className="relative z-10 flex items-center gap-1.5">
                            {isInstalled ? (
                              <Button
                                size="sm"
                                variant="plain"
                                icon={ExternalLink}
                                testId={`card-open-${item.slug}`}
                                onClick={() => void navigate(`/admin/sector/${item.slug}`)}
                              >
                                Open
                              </Button>
                            ) : canEdit ? (
                              <Button
                                size="sm"
                                variant="primary"
                                icon={Plus}
                                busy={busySlug === item.slug}
                                disabled={!item.compatible || (item.tier === "code" && !item.codeAvailable)}
                                testId={`card-install-${item.slug}`}
                                onClick={() => void installSector(item)}
                              >
                                Install
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => void navigate(`/admin/store/${item.slug}`)}
                              >
                                Inspect
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      ) : (
        <section aria-label="Installed Sectors" className="grid gap-3">
          {activeInstalled.length === 0 ? (
            <Empty
              icon={Store}
              title="No Sectors installed yet"
              body="Switch to the Store tab to install a Tier 1 Runtime or Tier 2 Code Sector in one click."
            >
              <Button variant="primary" onClick={() => setTab("store")}>Browse Sectors Store</Button>
            </Empty>
          ) : (
            activeInstalled.map((inst) => (
              <div
                key={inst.slug}
                data-testid={`installed-sector-${inst.slug}`}
                className="card flex flex-wrap items-center gap-4 p-4"
              >
                <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-line bg-raised text-accent">
                  <NamedIcon name={inst.manifest.icon} size={20} />
                </span>
                <div className="min-w-0 flex-1 basis-48">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/admin/sector/${inst.slug}`} className="font-display text-sm font-semibold text-ink hover:text-accent">
                      {inst.manifest.name}
                    </Link>
                    <Badge tone={inst.tier === "code" ? "info" : "plain"}>
                      {inst.tier === "code" ? "Code Sector" : "Runtime"}
                    </Badge>
                    <Badge tone={inst.enabled ? "ok" : "warn"}>
                      {inst.enabled ? "Active" : "Disabled"}
                    </Badge>
                  </div>
                  <p className="num mt-0.5 truncate text-xs text-dim">
                    v{inst.version} · {plural(inst.recordCount, "record")} · {categoryLabel(inst.manifest.category)}
                  </p>
                </div>

                <label className="flex items-center gap-2 text-xs font-medium text-soft">
                  <span>Pin to Sidebar</span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="switch"
                    checked={inst.pinned}
                    disabled={!canEdit || busySlug === inst.slug}
                    aria-label={`Pin ${inst.manifest.name} to sidebar`}
                    onChange={(event) => void togglePin(inst.slug, event.target.checked)}
                  />
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/admin/sector/${inst.slug}`} className="btn btn-primary btn-sm">
                    Open Sector
                  </Link>
                  <Link href={`/admin/store/${inst.slug}`} className="btn btn-plain btn-sm">
                    Store Page
                  </Link>
                  {canEdit && (
                    <Button
                      size="sm"
                      variant="danger"
                      icon={Trash2}
                      busy={busySlug === inst.slug}
                      onClick={() => void uninstallSector(inst.slug, inst.manifest.name)}
                    >
                      Uninstall
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </section>
      )}
    </div>
  );
}
