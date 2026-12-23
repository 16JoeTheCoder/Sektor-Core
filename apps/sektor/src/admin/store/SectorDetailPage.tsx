import type { FieldDef, SectorCatalogItem, SectorPreviewScreen } from "@sektor/core";
import {
  Check,
  ChevronRight,
  Code2,
  Cpu,
  Database,
  ExternalLink,
  FormInput,
  Globe,
  Lock,
  Plus,
  ShieldCheck,
  Table2,
  Terminal,
  Trash2,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useAdmin } from "../lib/context";
import { confirmDialog, toast } from "../lib/dialog";
import { formatDate, plural } from "../lib/format";
import { Link, navigate, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { Badge, Button, CopyButton, cx, Empty, ErrorState, JsonView, Panel, Skeleton } from "../ui/kit";
import { SectorBannerArt } from "./SectorArtwork";
import { categoryLabel } from "./SectorsStorePage";

type PreviewTabId = SectorPreviewScreen["id"];

const TAB_META: { id: PreviewTabId; label: string; icon: typeof Table2 }[] = [
  { id: "admin-table", label: "Admin Table", icon: Table2 },
  { id: "record-form", label: "Record Form", icon: FormInput },
  { id: "public-output", label: "Public Output", icon: Globe },
  { id: "mcp-json", label: "MCP JSON", icon: Code2 },
];

function formatConstraints(field: FieldDef): string {
  const parts: string[] = [];
  if (field.min !== undefined) parts.push(`min ${field.min}`);
  if (field.max !== undefined) parts.push(`max ${field.max}`);
  if (field.options?.length) parts.push(`${field.options.length} options`);
  if (field.default !== undefined) parts.push(`default ${JSON.stringify(field.default)}`);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

function LivePreviewStage({ sector, activeTab }: { sector: SectorCatalogItem; activeTab: PreviewTabId }) {
  const screen = sector.previewScreens.find((s) => s.id === activeTab) ?? sector.previewScreens[0];
  const tableScreen = sector.previewScreens.find((s) => s.id === "admin-table");
  const samples = tableScreen?.sampleRecords ?? [];
  const cols = sector.fields.slice(0, 4);

  return (
    <div className="flex flex-col gap-3">
      <div
        className="adm-backdrop flex min-h-64 flex-col justify-center overflow-hidden rounded-xl border border-line p-4 sm:min-h-72 sm:p-5"
        data-testid={`preview-stage-${activeTab}`}
      >
        {activeTab === "admin-table" && (
          <div className="overflow-hidden rounded-lg border border-line bg-card text-xs">
            <div className="flex items-center justify-between gap-2 border-b border-line bg-raised px-3.5 py-2.5">
              <span className="font-display font-semibold text-ink">{sector.name}</span>
              <span className="rounded-md bg-accent px-2.5 py-1 text-2xs font-semibold text-accent-ink">
                + New Record
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="table min-w-[28rem] text-xs">
                <thead>
                  <tr>
                    {cols.map((f) => (
                      <th key={f.key} className="px-3 py-2">{f.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {(samples.length > 0 ? samples : [Object.fromEntries(cols.map((f) => [f.key, f.placeholder ?? f.default ?? f.label]))]).map((row, idx) => (
                    <tr key={idx}>
                      {cols.map((f, ci) => {
                        const raw = row[f.key];
                        const val = raw === undefined || raw === null ? "—" : typeof raw === "boolean" ? (raw ? "Yes" : "No") : String(raw);
                        return (
                          <td key={f.key} className={cx("px-3 py-2.5", ci === 0 ? "font-medium text-ink" : "text-soft")}>
                            {f.type === "select" ? <Badge tone="info">{val}</Badge> : <span className="line-clamp-1">{val}</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === "record-form" && (
          <div className="mx-auto grid w-full max-w-lg gap-3 rounded-lg border border-line bg-card p-4 text-xs">
            <div className="flex items-center justify-between border-b border-line pb-2.5">
              <span className="font-display text-sm font-semibold text-ink">New {sector.name} Record</span>
              <Badge tone="plain">FieldDef[]</Badge>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {sector.fields.slice(0, 6).map((f) => {
                const sampleVal = samples[0]?.[f.key];
                const display = sampleVal !== undefined ? String(sampleVal) : (f.placeholder ?? (f.default !== undefined ? String(f.default) : `Enter ${f.label.toLowerCase()}`));
                return (
                  <div key={f.key} className={cx("grid gap-1", (f.type === "textarea" || f.type === "markdown") && "sm:col-span-2")}>
                    <span className="flex items-center justify-between text-2xs font-medium text-soft">
                      <span>{f.label}{f.required ? " *" : ""}</span>
                      <span className="num text-dim">{f.type}</span>
                    </span>
                    <div className="well truncate px-2.5 py-1.5 text-ink">{display}</div>
                  </div>
                );
              })}
            </div>
            <div className="flex justify-end gap-2 border-t border-line pt-2.5">
              <span className="rounded-md border border-line bg-raised px-3 py-1 text-2xs text-soft">Cancel</span>
              <span className="rounded-md bg-accent px-3 py-1 text-2xs font-semibold text-accent-ink">Save Record</span>
            </div>
          </div>
        )}

        {activeTab === "public-output" && (
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-card px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Badge tone={sector.publicApi ? "ok" : "info"}>
                  {sector.publicApi ? "GET" : "POST"}
                </Badge>
                <code className="num truncate text-xs text-ink">
                  {screen?.publicEndpoint ?? (sector.publicApi ? `/api/public/sectors/${sector.slug}` : `/api/sectors/${sector.slug}/submit`)}
                </code>
              </div>
              <Badge tone="plain">Astro SSR Ready</Badge>
            </div>
            <JsonView
              className="max-h-48"
              value={
                sector.publicApi
                  ? {
                      ok: true,
                      data: {
                        slug: sector.slug,
                        name: sector.name,
                        installed: true,
                        publicApi: true,
                        records: samples.slice(0, 2).map((data, i) => ({ id: `rec_${i + 1}`, status: "published", data })),
                      },
                    }
                  : {
                      endpoint: screen?.publicEndpoint ?? `/api/sectors/${sector.slug}/submit`,
                      method: "POST",
                      body: samples[0] ?? { name: "Ada", email: "ada@example.com", message: "Requesting quote" },
                      honeypotField: "website",
                    }
              }
            />
          </div>
        )}

        {activeTab === "mcp-json" && (
          <div className="grid gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="num text-xs font-medium text-soft">POST /mcp · JSON-RPC 2.0</span>
              <Badge tone="ok" icon={ShieldCheck}>0 extra MCP tools</Badge>
            </div>
            <JsonView
              className="max-h-56"
              value={
                screen?.mcpExample ?? {
                  tool: "cms_read",
                  arguments: { target: "records", slug: sector.slug, limit: 20 },
                }
              }
            />
          </div>
        )}
      </div>

      {screen?.caption && (
        <p className="text-xs text-soft">{screen.caption}</p>
      )}
    </div>
  );
}

export default function SectorDetailPage() {
  const { segments } = useRoute();
  const slug = segments[1] ?? "";
  const { sectors, canEdit, reloadSectors, reloadModules } = useAdmin();
  const remote = useApi(slug ? "GET /api/sectors/registry/:slug" : null, { params: { slug } });
  const sector = remote.data ?? sectors.find((s) => s.slug === slug) ?? null;

  const [activeTab, setActiveTab] = useState<PreviewTabId>("admin-table");
  const [busy, setBusy] = useState(false);

  if (!sector) {
    if (remote.error) return <ErrorState message={remote.error.message} onRetry={() => void remote.reload()} />;
    if (remote.loading) return <Skeleton className="h-96" />;
    return (
      <Empty icon={Code2} title="Sector not found" body="This Sector is not listed in the active registry.">
        <Link href="/admin/store" className="btn btn-plain">Back to Sectors Store</Link>
      </Empty>
    );
  }

  const isInstalled = sector.installed && !sector.installedState?.archived;
  const pinned = sector.installedState?.pinned ?? false;
  const cliCommand = `sektor sector install ${sector.slug}`;

  const handleInstall = async () => {
    if (!canEdit) return;
    setBusy(true);
    try {
      await api("POST /api/sectors/install/:slug", { params: { slug: sector.slug }, body: { pinned: true } });
      await Promise.all([reloadSectors(), reloadModules(), remote.reload()]);
      toast(`${sector.name} installed.`);
    } catch (error) {
      toast(errorMessage(error), "warn");
    } finally {
      setBusy(false);
    }
  };

  const handleUninstall = async () => {
    if (!canEdit) return;
    const ok = await confirmDialog({
      title: `Uninstall ${sector.name}?`,
      body: "Records are archived safely in D1 and will be restored if you reinstall this Sector.",
      confirmLabel: "Uninstall Sector",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api("DELETE /api/sectors/install/:slug", { params: { slug: sector.slug } });
      await Promise.all([reloadSectors(), reloadModules(), remote.reload()]);
      toast(`${sector.name} uninstalled.`);
    } catch (error) {
      toast(errorMessage(error), "warn");
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePin = async (nextPinned: boolean) => {
    if (!canEdit || !isInstalled) return;
    setBusy(true);
    try {
      await api("PATCH /api/sectors/install/:slug", { params: { slug: sector.slug }, body: { pinned: nextPinned } });
      await Promise.all([reloadSectors(), remote.reload()]);
      toast(nextPinned ? "Pinned to sidebar." : "Removed from sidebar.");
    } catch (error) {
      toast(errorMessage(error), "warn");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6" data-testid={`sector-detail-${sector.slug}`}>
      {/* Breadcrumb */}
      <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5 text-xs text-dim">
        <Link href="/admin/store" className="hover:text-ink">Sectors Store</Link>
        <ChevronRight size={13} aria-hidden />
        <span>{categoryLabel(sector.category)}</span>
        <ChevronRight size={13} aria-hidden />
        <span className="font-medium text-ink" aria-current="page">{sector.name}</span>
      </nav>

      {/* Title Row */}
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-ink sm:text-3xl">{sector.name}</h1>
        {sector.verified && <Badge tone="ok" icon={ShieldCheck}>Verified</Badge>}
        <Badge tone={sector.tier === "code" ? "info" : "plain"} icon={sector.tier === "code" ? Code2 : Zap}>
          {sector.tier === "code" ? "Tier 2 Code Sector" : "Tier 1 Runtime"}
        </Badge>
        {isInstalled && <Badge tone="ok" icon={Check}>Installed</Badge>}
      </header>

      {/* Steam-Style Two-Column Layout (~65% left / ~35% right sticky) */}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,65fr)_minmax(0,35fr)]">
        {/* Left Main Column */}
        <div className="order-2 grid min-w-0 gap-6 lg:order-1">
          {/* Interactive 4-Tab Live Preview Gallery */}
          <section aria-label="Interactive preview gallery" className="card grid gap-4 p-4 sm:p-5">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="tablist" aria-label="Preview views">
              {TAB_META.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === id}
                  data-testid={`preview-tab-${id}`}
                  onClick={() => setActiveTab(id)}
                  className={cx(
                    "flex min-h-10 items-center justify-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                    activeTab === id
                      ? "border-accent bg-raised text-ink"
                      : "border-line bg-well text-soft hover:border-edge hover:text-ink",
                  )}
                >
                  <Icon size={14} className={activeTab === id ? "text-accent" : "text-dim"} aria-hidden />
                  <span>{label}</span>
                </button>
              ))}
            </div>
            <LivePreviewStage sector={sector} activeTab={activeTab} />
          </section>

          {/* About & Features */}
          <Panel title="About this Sector">
            <p className="text-sm leading-6 text-soft">{sector.description}</p>
            <ul className="mt-4 grid gap-2.5 sm:grid-cols-2">
              {sector.features.map((feat) => (
                <li key={feat} className="flex items-start gap-2.5 text-[0.8125rem] text-ink">
                  <Check size={15} className="mt-0.5 shrink-0 text-ok" aria-hidden />
                  <span>{feat}</span>
                </li>
              ))}
            </ul>
          </Panel>

          {/* Architecture & Schema Blueprint */}
          <Panel
            title="Architecture & Schema Blueprint"
            note={<Badge tone="ok" icon={Cpu}>0 extra MCP tools</Badge>}
            action={
              sector.publicApi ? (
                <Badge tone="info" icon={Globe}>Public API: /api/public/sectors/{sector.slug}</Badge>
              ) : (
                <Badge tone="plain" icon={Lock}>Private Admin / Custom API</Badge>
              )
            }
          >
            {/* Desktop schema table */}
            <div className="hidden overflow-x-auto rounded-lg border border-line sm:block">
              <table className="table min-w-[30rem]">
                <thead>
                  <tr>
                    <th scope="col">Key</th>
                    <th scope="col">Label</th>
                    <th scope="col">Type</th>
                    <th scope="col">Required</th>
                    <th scope="col">Constraints</th>
                  </tr>
                </thead>
                <tbody>
                  {sector.fields.map((field) => (
                    <tr key={field.key}>
                      <td className="num font-medium text-ink">{field.key}</td>
                      <td className="text-soft">{field.label}</td>
                      <td><Badge tone="info">{field.type}</Badge></td>
                      <td>{field.required ? <Badge tone="warn">Required</Badge> : <span className="text-xs text-dim">Optional</span>}</td>
                      <td className="num text-xs text-dim">{formatConstraints(field)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile stacked field cards */}
            <div className="grid gap-2.5 sm:hidden" data-testid="schema-blueprint-mobile">
              {sector.fields.map((field) => (
                <div key={field.key} className="grid gap-2 rounded-lg border border-line bg-well p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="num break-all text-xs font-semibold text-ink">{field.key}</p>
                      <p className="text-xs text-soft">{field.label}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="info">{field.type}</Badge>
                      {field.required ? (
                        <Badge tone="warn">Required</Badge>
                      ) : (
                        <Badge tone="plain">Optional</Badge>
                      )}
                    </div>
                  </div>
                  <p className="num border-t border-line/70 pt-2 text-2xs text-dim">
                    Constraints: <span className="text-soft">{formatConstraints(field)}</span>
                  </p>
                </div>
              ))}
            </div>
            <div
              className="mt-4 flex items-start gap-3 rounded-lg border border-line px-3.5 py-3 text-[0.8125rem]"
              style={{ background: "var(--adm-accent-soft)" }}
            >
              <ShieldCheck size={17} className="mt-0.5 shrink-0 text-accent" aria-hidden />
              <p className="text-soft">
                <strong className="font-semibold text-ink">0 extra MCP tools:</strong> AI agents inspect and mutate records using Sektor&apos;s fixed 5-tool surface (<code className="num text-ink">cms_read</code> &amp; <code className="num text-ink">cms_patch</code>), keeping your LLM token budget strictly bounded.
              </p>
            </div>
          </Panel>

          {/* Recent Updates */}
          <Panel title="Recent Updates">
            <ul className="divide-y divide-line">
              {sector.changelog.map((entry) => (
                <li key={entry.version} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge tone="plain">v{entry.version}</Badge>
                    <span className="num text-xs text-dim">{formatDate(entry.date)}</span>
                  </div>
                  <ul className="mt-2 grid gap-1.5 text-[0.8125rem] text-soft">
                    {entry.notes.map((note, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
                        <span>{note}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </Panel>
        </div>

        {/* Right Sticky Column */}
        <aside className="order-1 grid min-w-0 gap-4 lg:sticky lg:top-20 lg:order-2" aria-label="Sector installation details">
          {/* Header graphic + verified strip */}
          <div className="card overflow-hidden">
            <SectorBannerArt slug={sector.slug} category={sector.category} tier={sector.tier} className="aspect-[16/8] w-full" />
            <div className="flex items-center justify-between gap-2 border-t border-line bg-raised px-4 py-2.5 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                <ShieldCheck size={14} className="text-ok" aria-hidden />
                {sector.verified ? "SHA-256 Verified Manifest" : "Community Manifest"}
              </span>
              <span className="num text-2xs text-dim">{sector.sha256.slice(0, 10)}</span>
            </div>
            <p className="p-4 text-[0.8125rem] leading-5 text-soft">{sector.tagline}</p>
          </div>

          {/* Install Box */}
          <div className="card grid gap-3 p-4">
            {isInstalled ? (
              <>
                <Button
                  variant="primary"
                  icon={ExternalLink}
                  className="w-full"
                  testId="detail-open-sector"
                  onClick={() => void navigate(`/admin/sector/${sector.slug}`)}
                >
                  Open Sector
                </Button>
                {canEdit && (
                  <Button
                    variant="danger"
                    icon={Trash2}
                    busy={busy}
                    className="w-full"
                    testId="detail-uninstall-sector"
                    onClick={() => void handleUninstall()}
                  >
                    Uninstall
                  </Button>
                )}
              </>
            ) : canEdit ? (
              <Button
                variant="primary"
                icon={Plus}
                busy={busy}
                disabled={!sector.compatible || (sector.tier === "code" && !sector.codeAvailable)}
                className="w-full"
                testId="detail-install-sector"
                onClick={() => void handleInstall()}
              >
                {!sector.compatible ? `Requires Sektor ${sector.sektorCompat}` : "Install Sector"}
              </Button>
            ) : (
              <Badge tone="plain">Read-only viewer role</Badge>
            )}

            <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
              <div>
                <p className="text-[0.8125rem] font-medium text-ink">Pin to Sidebar</p>
                <p className="text-xs text-dim">{isInstalled ? "Show under Installed Sectors" : "Install first to pin"}</p>
              </div>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={isInstalled && pinned}
                disabled={!isInstalled || !canEdit || busy}
                aria-label="Pin to Sidebar"
                onChange={(event) => void handleTogglePin(event.target.checked)}
              />
            </div>

            <div className="well flex items-center gap-2 px-3 py-2">
              <Terminal size={14} className="shrink-0 text-dim" aria-hidden />
              <code className="num min-w-0 flex-1 truncate text-xs text-ink">{cliCommand}</code>
              <CopyButton text={cliCommand} label="Copy" />
            </div>
          </div>

          {/* Metadata Table */}
          <dl className="card divide-y divide-line text-[0.8125rem]">
            {[
              ["Tier", sector.tier === "code" ? "Tier 2 (Code Sector)" : "Tier 1 (Runtime)"],
              ["Version", `v${sector.version}`],
              ["Author", sector.author],
              ["License", sector.license],
              ["Sektor Compat", sector.sektorCompat],
              ["D1 Footprint", sector.d1Footprint],
            ].map(([label, val]) => (
              <div key={label} className="flex items-start justify-between gap-4 px-4 py-2.5">
                <dt className="shrink-0 text-dim">{label}</dt>
                <dd className="num text-right text-ink">{val}</dd>
              </div>
            ))}
          </dl>

          {/* Tags & Permissions */}
          <div className="card grid gap-3.5 p-4">
            <div>
              <p className="mb-2 text-xs font-semibold text-dim">Tags</p>
              <div className="flex flex-wrap gap-1.5">
                {sector.tags.map((tag) => (
                  <span key={tag} className="chip text-2xs">{tag}</span>
                ))}
              </div>
            </div>
            <div className="border-t border-line pt-3">
              <p className="mb-2 text-xs font-semibold text-dim">Permissions ({plural(sector.permissions.length, "scope")})</p>
              <div className="flex flex-wrap gap-1.5">
                {sector.permissions.map((perm) => (
                  <span key={perm} className="num rounded-md border border-line bg-well px-2 py-0.5 text-2xs text-soft">
                    {perm}
                  </span>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap gap-2 border-t border-line pt-3">
              <Badge tone="ok" icon={Check}>Workers Free ✓</Badge>
              <Badge tone="ok" icon={Database}>Auto-Update Safe ✓</Badge>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
