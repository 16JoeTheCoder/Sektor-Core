import { hydrateDefaults, validateFields, type FieldDef, type InstalledSectorState, type ModuleRecord, type Props } from "@sektor/core";
import {
  AlertTriangle,
  ExternalLink,
  Globe,
  LayoutGrid,
  Pencil,
  Plus,
  Rows3,
  Settings2,
  Trash2,
} from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useState } from "react";
import { isRecord, media, str } from "../../components/props";
import { CODE_SECTORS_ADMIN } from "../../sectors/admin-registry";
import { FieldForm } from "../fields/FieldForm";
import type { FormState } from "../fields/context";
import { api, ApiFailure, errorMessage, isCode } from "../lib/api";
import { useAdmin } from "../lib/context";
import { confirmDialog, toast } from "../lib/dialog";
import { formatNumber, plural, preview, timeAgo } from "../lib/format";
import { SMALL } from "../lib/media-query";
import { Link, navigate, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { NamedIcon } from "../ui/icons";
import {
  Badge,
  Button,
  CopyButton,
  cx,
  Empty,
  ErrorState,
  IconButton,
  JsonEditor,
  PageHeader,
  Panel,
  SearchInput,
  Segmented,
  Skeleton,
  SlideOver,
  StatusBadge,
} from "../ui/kit";
import { TabBar } from "../ui/tabs";
import { AgentButton } from "../ui/AgentButton";
import { TemplateFieldsDrawer } from "./TemplateFieldsDrawer";

const PAGE_SIZE = 50;
const TITLE_TYPES = ["text", "textarea", "url"];
const titleField = (fields: FieldDef[]) => fields.find((field) => TITLE_TYPES.includes(field.type)) ?? fields[0];
const recordTitle = (fields: FieldDef[], record: ModuleRecord) => {
  const field = titleField(fields);
  return (field && str(record.data[field.key])) || "Untitled";
};

function Cell({ field, value, currency }: { field: FieldDef; value: unknown; currency?: string }) {
  if (value === undefined || value === null || value === "") return <span className="text-dim">—</span>;
  switch (field.type) {
    case "boolean":
      return <Badge tone={value === true ? "ok" : "plain"}>{value === true ? "Yes" : "No"}</Badge>;
    case "number": {
      const formatted = typeof value === "number" ? formatNumber(value) : str(value);
      return <span className="num">{field.key === "price" && currency ? `${currency} ${formatted}` : formatted}</span>;
    }
    case "color":
      return (
        <span className="num flex items-center gap-2 text-xs">
          <span className="size-4 rounded border border-edge" style={{ background: /^#[0-9a-f]{6}$/i.test(str(value)) ? str(value) : undefined }} />
          {str(value)}
        </span>
      );
    case "media": {
      const image = media(value);
      return image ? (
        <img src={image.url} alt={image.alt} loading="lazy" className="checker h-9 w-14 rounded-md border border-line object-cover" />
      ) : (
        <span className="text-dim">No image</span>
      );
    }
    case "select": {
      const valStr = str(value);
      const label = field.options?.find((option) => option.value === valStr)?.label ?? valStr;
      const tone =
        valStr === "in_stock" || valStr === "replied"
          ? "ok"
          : valStr === "low_stock" || valStr === "preorder"
            ? "warn"
            : valStr === "out_of_stock"
              ? "bad"
              : "info";
      return <Badge tone={tone}>{label}</Badge>;
    }
    case "url":
      return <span className="num truncate text-xs text-accent">{preview(str(value), 48)}</span>;
    default:
      return <span className="line-clamp-2 break-words">{preview(str(value), 120)}</span>;
  }
}

function RecordDrawer({
  sector,
  record,
  onClose,
  onSaved,
}: {
  sector: InstalledSectorState;
  record: ModuleRecord | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { canEdit } = useAdmin();
  const facts = useApi("GET /api/settings/facts");
  const theme = useApi("GET /api/settings/theme");
  const fields = sector.manifest.fields;
  const [initial] = useState<Props>(() => hydrateDefaults(fields, record?.data));
  const [data, setData] = useState<Props>(initial);
  const [status, setStatus] = useState<"draft" | "published">(record?.status ?? "published");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const update = useCallback(
    (change: (state: FormState) => FormState) => setData((current) => change({ props: current, bindings: {} }).props),
    [],
  );

  const dirty = JSON.stringify(data) !== JSON.stringify(initial) || status !== (record?.status ?? "published");
  const close = async () => {
    if (
      !dirty ||
      (await confirmDialog({
        title: "Close without saving?",
        body: "Your changes to this record have not been saved.",
        confirmLabel: "Discard changes",
        tone: "danger",
      }))
    ) {
      onClose();
    }
  };

  const save = async () => {
    if (!canEdit) return;
    const issues = validateFields(fields, data);
    setErrors(Object.fromEntries(issues.map((issue) => [issue.path, issue.message])));
    if (issues.length > 0) {
      toast(`${plural(issues.length, "field needs", "fields need")} attention.`, "warn");
      return;
    }
    setBusy(true);
    try {
      if (record) {
        await api("PUT /api/modules/:slug/records/:id", {
          params: { slug: sector.slug, id: record.id },
          body: { _rev: record._rev, data, status },
        });
      } else {
        await api("POST /api/modules/:slug/records", {
          params: { slug: sector.slug },
          body: { data, status },
        });
      }
      toast(record ? "Record updated." : "Record created.");
      onSaved();
    } catch (error) {
      if (error instanceof ApiFailure && Array.isArray(error.details)) {
        setErrors(
          Object.fromEntries(
            error.details
              .filter(isRecord)
              .map((issue) => [str(issue.path).replace(/^\/data/, ""), str(issue.message)]),
          ),
        );
      }
      toast(
        isCode(error, "REV_CONFLICT")
          ? "Someone else updated this record. Re-open it to view latest changes."
          : errorMessage(error),
        "warn",
      );
      setBusy(false);
    }
  };

  return (
    <SlideOver
      title={record ? recordTitle(fields, record) : `New ${sector.manifest.name} Record`}
      onClose={() => void close()}
      width="34rem"
      testId="sector-record-drawer"
      footer={
        <>
          <div className="mr-auto">
            <Segmented
              label="Record status"
              value={status}
              onChange={(next) => { if (canEdit) setStatus(next); }}
              options={[
                { value: "published", label: "Live" },
                { value: "draft", label: "Draft" },
              ]}
            />
          </div>
          <Button onClick={() => void close()}>Cancel</Button>
          {canEdit && (
            <Button testId="sector-record-save" variant="primary" busy={busy} onClick={() => void save()}>
              Save Record
            </Button>
          )}
        </>
      }
    >
      <FieldForm
        fields={fields}
        props={data}
        onChange={update}
        facts={facts.data ?? []}
        theme={theme.data?.tokens ?? null}
        errors={errors}
        disabled={!canEdit}
      />
    </SlideOver>
  );
}

function SectorConfigManage({ sector, onChanged }: { sector: InstalledSectorState; onChanged: () => Promise<void> }) {
  const { canEdit, isOwner, reloadSectors, reloadModules } = useAdmin();
  const [configValue, setConfigValue] = useState<Record<string, unknown> | null>(sector.config);
  const [busy, setBusy] = useState<"config" | "toggle" | "uninstall" | "purge" | null>(null);

  const saveConfig = async () => {
    if (!canEdit || !configValue) return;
    setBusy("config");
    try {
      await api("PATCH /api/sectors/install/:slug", { params: { slug: sector.slug }, body: { config: configValue } });
      await onChanged();
      toast("Sector configuration saved.");
    } catch (error) {
      toast(errorMessage(error), "warn");
    } finally {
      setBusy(null);
    }
  };

  const patchFlags = async (patch: { pinned?: boolean; enabled?: boolean }) => {
    if (!canEdit) return;
    setBusy("toggle");
    try {
      await api("PATCH /api/sectors/install/:slug", { params: { slug: sector.slug }, body: patch });
      await Promise.all([reloadSectors(), reloadModules(), onChanged()]);
      toast("Sector settings updated.");
    } catch (error) {
      toast(errorMessage(error), "warn");
    } finally {
      setBusy(null);
    }
  };

  const softUninstall = async () => {
    if (!canEdit) return;
    const ok = await confirmDialog({
      title: `Soft uninstall ${sector.manifest.name}?`,
      body: "This disables the Sector and archives its records safely in D1. Reinstalling later restores every record.",
      confirmLabel: "Soft Uninstall",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("uninstall");
    try {
      await api("DELETE /api/sectors/install/:slug", { params: { slug: sector.slug } });
      await Promise.all([reloadSectors(), reloadModules()]);
      toast(`${sector.manifest.name} uninstalled (archived).`);
      void navigate("/admin/store");
    } catch (error) {
      toast(errorMessage(error), "warn");
      setBusy(null);
    }
  };

  const purgeSector = async () => {
    if (!isOwner) return;
    const ok = await confirmDialog({
      title: `Permanently purge ${sector.manifest.name}?`,
      body: `This permanently deletes the module and all ${plural(sector.recordCount, "record")} from D1. This cannot be undone.`,
      confirmLabel: "Purge Permanently",
      tone: "danger",
    });
    if (!ok) return;
    setBusy("purge");
    try {
      await api("DELETE /api/sectors/install/:slug", { params: { slug: sector.slug }, query: { purge: 1 } });
      await Promise.all([reloadSectors(), reloadModules()]);
      toast(`${sector.manifest.name} purged permanently.`);
      void navigate("/admin/store");
    } catch (error) {
      toast(errorMessage(error), "warn");
      setBusy(null);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]">
      <Panel title="Sector Configuration" note={<Badge tone="plain">JSON</Badge>}>
        <JsonEditor
          label={`${sector.manifest.name} configuration`}
          value={sector.config}
          rows={10}
          testId="sector-config-json"
          onChange={(next) =>
            setConfigValue(typeof next === "object" && next !== null && !Array.isArray(next) ? (next as Record<string, unknown>) : null)
          }
        />
        {configValue === null && (
          <p role="alert" className="mt-2 text-xs text-warn">Configuration must be a valid JSON object.</p>
        )}
        {canEdit && (
          <div className="mt-4 flex justify-end">
            <Button variant="primary" busy={busy === "config"} disabled={!configValue} onClick={() => void saveConfig()}>
              Save Configuration
            </Button>
          </div>
        )}
      </Panel>

      <div className="grid content-start gap-4">
        <Panel title="Sidebar & Activation">
          <div className="grid gap-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[0.8125rem] font-medium text-ink">Pin to Sidebar</p>
                <p className="text-xs text-dim">Display directly under Installed Sectors.</p>
              </div>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={sector.pinned}
                disabled={!canEdit || busy === "toggle"}
                aria-label="Pin to Sidebar"
                onChange={(e) => void patchFlags({ pinned: e.target.checked })}
              />
            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
              <div>
                <p className="text-[0.8125rem] font-medium text-ink">Sector Enabled</p>
                <p className="text-xs text-dim">Controls admin access and public API availability.</p>
              </div>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={sector.enabled}
                disabled={!canEdit || busy === "toggle"}
                aria-label="Enable Sector"
                onChange={(e) => void patchFlags({ enabled: e.target.checked })}
              />
            </div>
          </div>
        </Panel>

        {canEdit && (
          <Panel title="Uninstall & Lifecycle">
            <div className="grid gap-3">
              <div className="rounded-lg border border-line bg-well p-3.5">
                <p className="text-[0.8125rem] font-medium text-ink">Soft Uninstall</p>
                <p className="mt-1 text-xs text-soft">Disables the Sector while archiving records safely for future reinstall.</p>
                <Button size="sm" variant="danger" icon={Trash2} busy={busy === "uninstall"} className="mt-3" onClick={() => void softUninstall()}>
                  Soft Uninstall
                </Button>
              </div>

              {isOwner && (
                <div className="rounded-lg border border-bad/40 p-3.5" style={{ background: "var(--adm-danger-soft)" }}>
                  <p className="flex items-center gap-1.5 text-[0.8125rem] font-semibold text-bad">
                    <AlertTriangle size={14} aria-hidden />
                    Owner-Only Purge
                  </p>
                  <p className="mt-1 text-xs text-soft">
                    Permanently deletes this Sector and all {plural(sector.recordCount, "record")} from D1.
                  </p>
                  <Button size="sm" variant="danger" icon={Trash2} busy={busy === "purge"} testId="sector-purge-btn" className="mt-3" onClick={() => void purgeSector()}>
                    Purge Permanently
                  </Button>
                </div>
              )}
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}

function Tier1Workspace({ sector, onRefreshSector }: { sector: InstalledSectorState; onRefreshSector: () => Promise<void> }) {
  const { canEdit, reloadSectors, reloadModules } = useAdmin();
  const fields = sector.manifest.fields;
  const currency = typeof sector.config.currency === "string" ? sector.config.currency : undefined;
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim());
  const [offset, setOffset] = useState(0);
  const records = useApi("GET /api/modules/:slug/records", {
    params: { slug: sector.slug },
    query: { q: search, limit: PAGE_SIZE, offset },
  });
  const [view, setView] = useState<"table" | "cards">(() => {
    if (typeof window !== "undefined" && window.matchMedia(SMALL).matches) return "cards";
    return sector.manifest.viewMode === "cards" ? "cards" : "table";
  });
  const [editing, setEditing] = useState<ModuleRecord | "new" | null>(null);

  const rows = records.data?.records ?? [];
  const total = records.data?.total ?? 0;
  const main = titleField(fields);
  const columns = fields.filter((field) => field !== main).slice(0, 5);
  const cover = fields.find((field) => field.type === "media");

  const refresh = async () => {
    await Promise.all([records.reload(), reloadSectors(), reloadModules(), onRefreshSector()]);
  };

  const remove = async (record: ModuleRecord) => {
    if (!canEdit) return;
    const ok = await confirmDialog({
      title: `Delete ${recordTitle(fields, record)}?`,
      body: "This record will be permanently removed.",
      confirmLabel: "Delete Record",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await api("DELETE /api/modules/:slug/records/:id", { params: { slug: sector.slug, id: record.id } });
      toast("Record deleted.");
      await refresh();
    } catch (error) {
      toast(errorMessage(error), "warn");
    }
  };

  const rowActions = (record: ModuleRecord) => (
    <div className="flex justify-end gap-0.5">
      <IconButton label={`Edit ${recordTitle(fields, record)}`} icon={Pencil} onClick={() => setEditing(record)} />
      {canEdit && <IconButton label={`Delete ${recordTitle(fields, record)}`} icon={Trash2} onClick={() => void remove(record)} />}
    </div>
  );

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <SearchInput
          value={query}
          onChange={(value) => { setQuery(value); setOffset(0); }}
          label={`Search ${sector.manifest.name.toLowerCase()}`}
          className="w-full sm:w-72"
        />
        <Segmented
          label="View mode"
          value={view}
          onChange={setView}
          options={[
            { value: "table", label: "Table", icon: Rows3 },
            { value: "cards", label: "Cards", icon: LayoutGrid },
          ]}
        />
        <div className="ml-auto flex items-center gap-2">
          {canEdit && (
            <Button testId="sector-new-record" variant="primary" icon={Plus} onClick={() => setEditing("new")}>
              New Record
            </Button>
          )}
        </div>
      </div>

      {records.error && !records.data ? (
        <ErrorState message={records.error.message} onRetry={() => void records.reload()} />
      ) : !records.data ? (
        <Skeleton className="h-72" />
      ) : rows.length === 0 ? (
        <div className="card grid place-items-center gap-3 px-6 py-16 text-center">
          <NamedIcon name={sector.manifest.icon} size={28} strokeWidth={1.5} className="text-dim" />
          <p className="font-medium text-ink">{search ? "No records match your search" : `No ${sector.manifest.name} records yet`}</p>
          {!search && canEdit && (
            <Button variant="primary" icon={Plus} onClick={() => setEditing("new")}>
              Add First Record
            </Button>
          )}
        </div>
      ) : view === "table" ? (
        <div className="card overflow-x-auto" tabIndex={0} role="region" aria-label={`${sector.manifest.name} records`}>
          <table className="table min-w-[42rem]">
            <thead>
              <tr>
                <th scope="col">{main?.label ?? "Title"}</th>
                {columns.map((field) => (
                  <th key={field.key} scope="col" className={field.type === "number" ? "text-right!" : undefined}>
                    {field.label}
                  </th>
                ))}
                <th scope="col">Status</th>
                <th scope="col">Updated</th>
                <th scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((record) => (
                <tr key={record.id}>
                  <td className="max-w-64 font-medium">
                    <button type="button" onClick={() => setEditing(record)} className="line-clamp-2 text-left text-ink hover:text-accent">
                      {recordTitle(fields, record)}
                    </button>
                  </td>
                  {columns.map((field) => (
                    <td key={field.key} className={field.type === "number" ? "text-right" : "max-w-56"}>
                      <Cell field={field} value={record.data[field.key]} currency={currency} />
                    </td>
                  ))}
                  <td><StatusBadge status={record.status} /></td>
                  <td className="whitespace-nowrap text-soft">{timeAgo(record.updatedAt)}</td>
                  <td className="w-24">{rowActions(record)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {rows.map((record) => {
            const image = cover ? media(record.data[cover.key]) : null;
            return (
              <li key={record.id} className="card card-link relative flex flex-col overflow-hidden">
                {cover &&
                  (image ? (
                    <img
                      src={image.url}
                      alt={image.alt}
                      loading="lazy"
                      className="checker h-40 w-full border-b border-line object-cover"
                      style={{ objectPosition: `${(image.focalX ?? 0.5) * 100}% ${(image.focalY ?? 0.5) * 100}%` }}
                    />
                  ) : (
                    <div className="grid h-40 place-items-center border-b border-line bg-well text-dim">
                      <NamedIcon name={sector.manifest.icon} size={26} />
                    </div>
                  ))}
                <div className="flex flex-1 flex-col p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="min-w-0 font-semibold break-words text-ink">
                      <button type="button" onClick={() => setEditing(record)} className="text-left after:absolute after:inset-0 hover:text-accent">
                        {recordTitle(fields, record)}
                      </button>
                    </h2>
                    <StatusBadge status={record.status} />
                  </div>
                  <dl className="mt-3 mb-2 grid gap-2 text-[0.8125rem]">
                    {columns
                      .filter((field) => field !== cover)
                      .slice(0, 4)
                      .map((field) => (
                        <div key={field.key} className="flex items-baseline justify-between gap-4">
                          <dt className="shrink-0 text-dim">{field.label}</dt>
                          <dd className="min-w-0 text-right">
                            <Cell field={field} value={record.data[field.key]} currency={currency} />
                          </dd>
                        </div>
                      ))}
                  </dl>
                  <div className="relative z-10 mt-auto flex items-center justify-between border-t border-line pt-2 text-xs text-dim">
                    <span>{timeAgo(record.updatedAt)}</span>
                    {rowActions(record)}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {total > PAGE_SIZE && (
        <nav aria-label="Pagination" className="flex items-center justify-between text-[0.8125rem] text-soft">
          <span className="num">
            {offset + 1}–{Math.min(total, offset + PAGE_SIZE)} of {total}
          </span>
          <span className="flex gap-2">
            <Button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              Previous
            </Button>
            <Button disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
              Next
            </Button>
          </span>
        </nav>
      )}

      {editing && (
        <RecordDrawer
          key={editing === "new" ? "new" : editing.id}
          sector={sector}
          record={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

export default function InstalledSectorPage() {
  const { segments } = useRoute();
  const slug = segments[1] ?? "";
  const { installedSectors, canEdit, reloadSectors, reloadModules } = useAdmin();
  const detail = useApi(slug ? "GET /api/sectors/registry/:slug" : null, { params: { slug } });
  const [tab, setTab] = useState<"workspace" | "manage">("workspace");
  const [fieldsOpen, setFieldsOpen] = useState(false);

  const { reload: reloadDetail } = detail;
  useEffect(() => {
    const onRecordsChanged = (event: Event) => {
      const changedSlug = (event as CustomEvent<{ slug?: string }>).detail?.slug;
      if (!changedSlug || changedSlug === slug) {
        void Promise.all([reloadDetail(), reloadSectors(), reloadModules()]);
      }
    };
    window.addEventListener("sektor:sector-records-changed", onRecordsChanged);
    return () => window.removeEventListener("sektor:sector-records-changed", onRecordsChanged);
  }, [slug, reloadDetail, reloadSectors, reloadModules]);

  const sector =
    detail.data?.installedState ??
    installedSectors.find((s) => s.slug === slug && !s.archived) ??
    null;

  if (!sector || sector.archived) {
    if (detail.loading) return <Skeleton className="h-96" />;
    return (
      <Empty
        icon={Settings2}
        title="Sector is not installed"
        body="Install this Sector from the Sectors Store to activate its workspace and API."
      >
        <Link href={slug ? `/admin/store/${slug}` : "/admin/store"} className="btn btn-primary">
          Open in Sectors Store
        </Link>
      </Empty>
    );
  }

  const CustomCodePanel = Object.hasOwn(CODE_SECTORS_ADMIN, slug) ? CODE_SECTORS_ADMIN[slug] : undefined;
  const publicEndpoint = `/api/public/sectors/${sector.slug}`;

  return (
    <div data-testid={`installed-sector-view-${sector.slug}`}>
      <PageHeader
        title={sector.manifest.name}
        detail={
          <span className="inline-flex flex-wrap items-center gap-2">
            <Badge tone={sector.tier === "code" ? "info" : "plain"}>
              {sector.tier === "code" ? "Tier 2 Code Sector" : "Tier 1 Runtime"}
            </Badge>
            <span className="num text-xs text-dim">v{sector.version}</span>
            {!CustomCodePanel && <span className="num text-xs text-soft">{plural(sector.recordCount, "record")}</span>}
            {sector.manifest.publicApi && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-well py-0.5 pr-1 pl-2.5 text-xs">
                <Globe size={12} className="text-ok" aria-hidden />
                <code className="num text-ink">{publicEndpoint}</code>
                <CopyButton text={`${window.location.origin}${publicEndpoint}`} label="Copy URL" />
              </span>
            )}
          </span>
        }
      >
        {!CustomCodePanel && canEdit && <Button size="sm" onClick={() => setFieldsOpen(true)} testId="open-template-fields">Template &amp; Fields</Button>}
        <AgentButton source="sectors" label={sector.manifest.name} targetRef={`@sector:${sector.slug}`} focus={{ kind: sector.slug === "stock-manager" ? "stock" : sector.slug === "redirects-manager" ? "redirects" : sector.slug === "webhooks-automation" ? "webhooks" : "sector", slug: sector.slug }} />
        <Link href={`/admin/store/${sector.slug}`} className="btn btn-plain btn-sm">
          <ExternalLink size={14} aria-hidden />
          Store Page
        </Link>
      </PageHeader>
      {fieldsOpen && <TemplateFieldsDrawer sector={sector} onClose={() => setFieldsOpen(false)} onChanged={async () => { await Promise.all([detail.reload(), reloadSectors()]); }} />}

      <TabBar
        label={`${sector.manifest.name} sections`}
        value={tab}
        onChange={(id) => setTab(id as "workspace" | "manage")}
        tabs={[
          { id: "workspace", label: CustomCodePanel ? "Inbox & Workspace" : "Records" },
          { id: "manage", label: "Config & Manage" },
        ]}
      />

      {tab === "workspace" ? (
        CustomCodePanel ? (
          <CustomCodePanel
            slug={sector.slug}
            readOnly={!canEdit}
            onToast={(msg, tone) => toast(msg, tone === "err" ? "bad" : "ok")}
          />
        ) : (
          <Tier1Workspace
            sector={sector}
            onRefreshSector={async () => {
              await Promise.all([detail.reload(), reloadSectors()]);
            }}
          />
        )
      ) : (
        <SectorConfigManage
          sector={sector}
          onChanged={async () => {
            await Promise.all([detail.reload(), reloadSectors()]);
          }}
        />
      )}
    </div>
  );
}
