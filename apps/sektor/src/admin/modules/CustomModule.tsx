import { hydrateDefaults, validateFields, type FieldDef, type ModuleManifest, type ModuleRecord, type Props } from "@sektor/core";
import { LayoutGrid, Pencil, Plus, Rows3, SlidersHorizontal, Trash2 } from "lucide-react";
import { useCallback, useDeferredValue, useState } from "react";
import { isRecord, media, str } from "../../components/props";
import { FieldForm } from "../fields/FieldForm";
import type { FormState } from "../fields/context";
import { api, ApiFailure, errorMessage, isCode } from "../lib/api";
import { useAdmin } from "../lib/context";
import { confirmDialog, toast } from "../lib/dialog";
import { formatNumber, plural, preview, timeAgo } from "../lib/format";
import { SMALL } from "../lib/media-query";
import { Link, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { NamedIcon } from "../ui/icons";
import { Badge, Button, Empty, ErrorState, IconButton, Modal, PageHeader, SearchInput, Segmented, Skeleton, StatusBadge } from "../ui/kit";

const PAGE_SIZE = 50;
const TITLE_TYPES = ["text", "textarea", "url"];
const titleField = (fields: FieldDef[]) => fields.find((field) => TITLE_TYPES.includes(field.type)) ?? fields[0];
const recordTitle = (fields: FieldDef[], record: ModuleRecord) => { const field = titleField(fields); return (field && str(record.data[field.key])) || "Untitled"; };

/** One value, drawn by its declared type. */
function Cell({ field, value }: { field: FieldDef; value: unknown }) {
  if (value === undefined || value === null || value === "") return <span className="text-dim">Empty</span>;
  switch (field.type) {
    case "boolean": return <Badge tone={value === true ? "ok" : "plain"}>{value === true ? "Yes" : "No"}</Badge>;
    case "number": return <span className="num">{typeof value === "number" ? formatNumber(value) : str(value)}</span>;
    case "color": return <span className="num flex items-center gap-2 text-xs"><span className="size-4 rounded border border-edge" style={{ background: /^#[0-9a-f]{6}$/i.test(str(value)) ? str(value) : undefined }} />{str(value)}</span>;
    case "media": { const image = media(value); return image ? <img src={image.url} alt={image.alt} loading="lazy" className="checker h-9 w-14 rounded-md border border-line object-cover" /> : <span className="text-dim">No image</span>; }
    case "select": return <Badge>{field.options?.find((option) => option.value === value)?.label ?? str(value)}</Badge>;
    case "array": return <span className="text-soft">{plural(Array.isArray(value) ? value.length : 0, "item")}</span>;
    case "object": return <span className="text-soft">{isRecord(value) ? preview(Object.values(value).filter((entry) => typeof entry !== "object").join(", "), 48) : ""}</span>;
    default: return <span className="line-clamp-2 break-words">{preview(str(value), 120)}</span>;
  }
}

function RecordEditor({ module, record, onClose, onSaved }: { module: ModuleManifest; record: ModuleRecord | null; onClose: () => void; onSaved: () => void }) {
  const { canEdit } = useAdmin();
  const facts = useApi("GET /api/settings/facts");
  const theme = useApi("GET /api/settings/theme");
  const [initial] = useState<Props>(() => hydrateDefaults(module.fields, record?.data));
  const [data, setData] = useState<Props>(initial);
  const [status, setStatus] = useState(record?.status ?? "published");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const update = useCallback((change: (state: FormState) => FormState) => setData((current) => change({ props: current, bindings: {} }).props), []);
  const dirty = JSON.stringify(data) !== JSON.stringify(initial) || status !== (record?.status ?? "published");
  const close = async () => { if (!dirty || (await confirmDialog({ title: "Close without saving?", body: "Your changes to this entry have not been saved.", confirmLabel: "Discard changes", tone: "danger" }))) onClose(); };
  const save = async () => {
    const issues = validateFields(module.fields, data);
    setErrors(Object.fromEntries(issues.map((issue) => [issue.path, issue.message])));
    if (issues.length > 0) { toast(`${plural(issues.length, "field needs", "fields need")} attention.`, "warn"); return; }
    setBusy(true);
    try {
      if (record) await api("PUT /api/modules/:slug/records/:id", { params: { slug: module.slug, id: record.id }, body: { _rev: record._rev, data, status } });
      else await api("POST /api/modules/:slug/records", { params: { slug: module.slug }, body: { data, status } });
      toast(record ? "Entry saved." : "Entry added.");
      onSaved();
    } catch (error) {
      if (error instanceof ApiFailure && Array.isArray(error.details)) setErrors(Object.fromEntries(error.details.filter(isRecord).map((issue) => [str(issue.path).replace(/^\/data/, ""), str(issue.message)])));
      toast(isCode(error, "REV_CONFLICT") ? "Someone else changed this entry. Close it and open it again." : errorMessage(error), "warn");
      setBusy(false);
    }
  };
  return (
    <Modal title={record ? recordTitle(module.fields, record) : `New entry in ${module.label}`} onClose={() => void close()} width="40rem" footer={
      <><div className="mr-auto"><Segmented label="Status" value={status} onChange={setStatus} options={[{ value: "published", label: "Live" }, { value: "draft", label: "Draft" }]} /></div><Button onClick={() => void close()}>Cancel</Button><Button testId="record-save" variant="primary" busy={busy} disabled={!canEdit} onClick={() => void save()}>Save entry</Button></>
    }><FieldForm fields={module.fields} props={data} onChange={update} facts={facts.data ?? []} theme={theme.data?.tokens ?? null} errors={errors} disabled={!canEdit} /></Modal>
  );
}

function Records({ module }: { module: ModuleManifest }) {
  const { canEdit, isOwner, reloadModules } = useAdmin();
  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim());
  const [offset, setOffset] = useState(0);
  const records = useApi("GET /api/modules/:slug/records", { params: { slug: module.slug }, query: { q: search, limit: PAGE_SIZE, offset } });
  const hasImage = module.fields.some((field) => field.type === "media");
  const [view, setView] = useState<"table" | "cards">(() => (hasImage || matchMedia(SMALL).matches ? "cards" : "table"));
  const [editing, setEditing] = useState<ModuleRecord | "new" | null>(null);
  const rows = records.data?.records ?? [];
  const total = records.data?.total ?? 0;
  const main = titleField(module.fields);
  const columns = module.fields.filter((field) => field !== main).slice(0, 5);
  const cover = module.fields.find((field) => field.type === "media");
  const refresh = () => { void records.reload(); void reloadModules(); };
  const remove = async (record: ModuleRecord) => {
    if (!(await confirmDialog({ title: `Delete ${recordTitle(module.fields, record)}?`, body: "The entry is removed for good.", confirmLabel: "Delete entry", tone: "danger" }))) return;
    try { await api("DELETE /api/modules/:slug/records/:id", { params: { slug: module.slug, id: record.id } }); toast("Entry deleted."); refresh(); } catch (error) { toast(errorMessage(error), "warn"); }
  };
  const actions = (record: ModuleRecord) => <div className="flex justify-end"><IconButton label={`Edit ${recordTitle(module.fields, record)}`} icon={Pencil} onClick={() => setEditing(record)} /><IconButton label={`Delete ${recordTitle(module.fields, record)}`} icon={Trash2} disabled={!canEdit} onClick={() => void remove(record)} /></div>;

  return (
    <div data-testid="custom-module-view">
      <PageHeader title={module.label} detail={plural(total, "entry", "entries")}>
        {isOwner && <Link href="/admin/settings/modules" className="btn btn-plain"><SlidersHorizontal size={16} aria-hidden />Edit fields</Link>}
        <Button testId="record-new" variant="primary" icon={Plus} disabled={!canEdit} onClick={() => setEditing("new")}>New entry</Button>
      </PageHeader>
      <div className="mb-5 flex flex-wrap gap-2"><SearchInput value={query} onChange={(value) => { setQuery(value); setOffset(0); }} label={`Search ${module.label.toLowerCase()}`} className="w-full sm:w-72" />
        <Segmented label="Layout" value={view} onChange={setView} options={[{ value: "table", label: "Table", icon: Rows3 }, { value: "cards", label: "Cards", icon: LayoutGrid }]} /></div>
      {records.error && !records.data ? <ErrorState message={records.error.message} onRetry={() => void records.reload()} /> : !records.data ? <Skeleton className="h-72" /> : rows.length === 0 ? (
        <div className="card grid place-items-center gap-3 px-6 py-16 text-center"><NamedIcon name={module.icon} size={28} strokeWidth={1.5} className="text-dim" /><p className="font-medium">{search ? "No entries match" : `Nothing in ${module.label} yet`}</p>{!search && <Button disabled={!canEdit} icon={Plus} onClick={() => setEditing("new")}>Add the first entry</Button>}</div>
      ) : view === "table" ? (
        <div className="card relative overflow-x-auto" tabIndex={0} role="region" aria-label={`${module.label} entries`}>
          <table className="table min-w-[42rem]"><thead><tr><th scope="col">{main?.label ?? "Entry"}</th>{columns.map((field) => <th key={field.key} scope="col" className={field.type === "number" ? "text-right!" : undefined}>{field.label}</th>)}<th scope="col">Status</th><th scope="col">Updated</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>{rows.map((record) => <tr key={record.id}><td className="max-w-64 font-medium"><button type="button" onClick={() => setEditing(record)} className="line-clamp-2 text-left hover:text-sky">{recordTitle(module.fields, record)}</button></td>{columns.map((field) => <td key={field.key} className={field.type === "number" ? "text-right" : "max-w-56"}><Cell field={field} value={record.data[field.key]} /></td>)}<td><StatusBadge status={record.status} /></td><td className="whitespace-nowrap text-soft">{timeAgo(record.updatedAt)}</td><td className="w-24">{actions(record)}</td></tr>)}</tbody></table>
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {rows.map((record) => {
            const image = cover ? media(record.data[cover.key]) : null;
            return (
              <li key={record.id} className="card card-link relative flex flex-col overflow-hidden">
                {cover && (image ? <img src={image.url} alt={image.alt} loading="lazy" className="checker h-40 w-full border-b border-line object-cover" style={{ objectPosition: `${(image.focalX ?? 0.5) * 100}% ${(image.focalY ?? 0.5) * 100}%` }} /> : <div className="grid h-40 place-items-center border-b border-line bg-well text-dim"><NamedIcon name={module.icon} size={26} /></div>)}
                <div className="flex flex-1 flex-col p-4"><div className="flex items-start justify-between gap-2"><h2 className="min-w-0 font-semibold break-words"><button type="button" onClick={() => setEditing(record)} className="text-left after:absolute after:inset-0">{recordTitle(module.fields, record)}</button></h2><StatusBadge status={record.status} /></div>
                  <dl className="mt-3 mb-2 grid gap-2 text-[0.8125rem]">{columns.filter((field) => field !== cover).slice(0, 4).map((field) => <div key={field.key} className="flex items-baseline justify-between gap-4"><dt className="shrink-0 text-dim">{field.label}</dt><dd className="min-w-0 text-right"><Cell field={field} value={record.data[field.key]} /></dd></div>)}</dl>
                  <div className="relative z-1 mt-auto flex items-center justify-between border-t border-line pt-2 text-xs text-dim">{timeAgo(record.updatedAt)}{actions(record)}</div></div>
              </li>
            );
          })}
        </ul>
      )}
      {total > PAGE_SIZE && <nav aria-label="Pages of entries" className="mt-4 flex items-center justify-between text-[0.8125rem] text-soft"><span className="num">{offset + 1} to {Math.min(total, offset + PAGE_SIZE)} of {total}</span><span className="flex gap-2"><Button disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous</Button><Button disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next</Button></span></nav>}
      {editing && <RecordEditor key={editing === "new" ? "new" : editing.id} module={module} record={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} />}
    </div>
  );
}

export default function CustomModule() {
  const { modules } = useAdmin();
  const { segments } = useRoute();
  const module = modules.find((item) => !item.builtIn && item.slug === segments[1]);
  return module ? <Records key={module.slug} module={module} /> : <Empty icon={LayoutGrid} title="This module doesn't exist" />;
}
