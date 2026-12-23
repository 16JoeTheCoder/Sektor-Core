import type { PageSummary } from "@sektor/core";
import { FilePlus2, Plus, Trash2 } from "lucide-react";
import { lazy, Suspense, useId, useState, type FormEvent } from "react";
import { api, errorMessage } from "../lib/api";
import { useAdmin } from "../lib/context";
import { confirmDialog, toast } from "../lib/dialog";
import { plural, slugify, timeAgo } from "../lib/format";
import { Link, navigate, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { Button, Empty, ErrorState, Field, IconButton, Modal, PageHeader, Ring, SearchInput, Segmented, SkeletonGrid, StatusBadge } from "../ui/kit";

const Studio = lazy(() => import("./studio/Studio"));

/** Small drawing of the page built from its section types, so pages can be told apart at a glance. */
function Wireframe({ types }: { types: string[] }) {
  const shapes: Record<string, { h: number; draw: (y: number) => React.ReactNode }> = {
    hero: { h: 34, draw: (y) => <><rect x="10" y={y + 8} width="46" height="5" rx="1.5" fill="var(--adm-ink)" fillOpacity="0.6" /><rect x="10" y={y + 16} width="34" height="2.5" rx="1" fill="var(--adm-muted)" fillOpacity="0.55" /><rect x="10" y={y + 23} width="15" height="5" rx="1.5" fill="var(--adm-accent)" /><rect x="74" y={y + 6} width="76" height="23" rx="2.5" fill="var(--adm-card-alt)" stroke="var(--adm-border)" strokeWidth="0.7" /></> },
    "metrics-strip": { h: 16, draw: (y) => <>{[0, 1, 2, 3].map((i) => <g key={i}><rect x={10 + i * 37} y={y + 3} width="12" height="5" rx="1.5" fill="var(--adm-accent)" fillOpacity="0.7" /><rect x={10 + i * 37} y={y + 10} width="24" height="2" rx="1" fill="var(--adm-muted)" fillOpacity="0.45" /></g>)}</> },
    "feature-grid": { h: 28, draw: (y) => <>{[0, 1, 2].map((i) => <g key={i}><rect x={10 + i * 48} y={y + 4} width="44" height="20" rx="2" fill="var(--adm-card-alt)" stroke="var(--adm-border)" strokeWidth="0.6" /><rect x={14 + i * 48} y={y + 8} width="5" height="5" rx="1" fill="var(--adm-accent)" /><rect x={14 + i * 48} y={y + 17} width="26" height="2" rx="1" fill="var(--adm-muted)" fillOpacity="0.5" /></g>)}</> },
    "pricing-cards": { h: 34, draw: (y) => <>{[0, 1].map((i) => <g key={i}><rect x={10 + i * 72} y={y + 4} width="68" height="26" rx="2.5" fill="var(--adm-card-alt)" stroke={i === 0 ? "var(--adm-accent)" : "var(--adm-border)"} strokeWidth=".8" /><rect x={16 + i * 72} y={y + 9} width="14" height="6" rx="1.5" fill="var(--adm-ink)" fillOpacity="0.6" /><rect x={16 + i * 72} y={y + 20} width="42" height="2" rx="1" fill="var(--adm-muted)" fillOpacity="0.5" /></g>)}</> },
    "cta-banner": { h: 22, draw: (y) => <><rect x="10" y={y + 3} width="140" height="16" rx="2.5" fill="var(--adm-accent-soft)" stroke="var(--adm-border)" strokeWidth="0.6" /><rect x="17" y={y + 8} width="40" height="5" rx="1.5" fill="var(--adm-ink)" fillOpacity="0.65" /><rect x="122" y={y + 8} width="20" height="6" rx="1.5" fill="var(--adm-accent)" /></> },
    "rich-story": { h: 34, draw: (y) => <><rect x="10" y={y + 5} width="38" height="5" rx="1.5" fill="var(--adm-ink)" fillOpacity="0.6" />{[0, 1, 2, 3, 4].map((i) => <rect key={i} x="64" y={y + 5 + i * 5} width={i === 4 ? 48 : 84} height="2" rx="1" fill="var(--adm-muted)" fillOpacity="0.5" />)}</> },
  };
  let y = 10;
  const blocks = types.map((type, i) => {
    const shape = shapes[type] ?? { h: 18, draw: (top: number) => <rect x="10" y={top + 3} width="140" height="12" rx="2" fill="var(--adm-card-alt)" /> };
    const node = <g key={`${type}-${i}`}>{shape.draw(y)}</g>;
    y += shape.h;
    return node;
  });
  return <svg viewBox="0 0 160 92" preserveAspectRatio="xMidYMin slice" className="block h-40 w-full bg-well" aria-hidden><rect x="10" y="4" width="14" height="2.5" rx="1" fill="var(--adm-muted)" fillOpacity="0.6" /><rect x="132" y="4" width="18" height="2.5" rx="1" fill="var(--adm-border)" /><g>{blocks}</g></svg>;
}

function NewPage({ pages, onClose }: { pages: PageSummary[]; onClose: () => void }) {
  const ids = { title: useId(), slug: useId(), from: useId() };
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState<string | null>(null);
  const [from, setFrom] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finalSlug = slug ?? slugify(title);
  const taken = pages.some((page) => page.slug === finalSlug);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const source = from ? await api("GET /api/pages/:slug", { params: { slug: from } }) : null;
      const page = await api("POST /api/pages", { body: { slug: finalSlug, title: title.trim(), seo: { title: title.trim(), description: source?.seo.description ?? "" }, sections: source?.draftSections ?? [] } });
      toast(`${page.title} created.`);
      void navigate(`/admin/pages/${page.slug}`, { force: true });
    } catch (cause) { setError(errorMessage(cause)); setBusy(false); }
  };
  return (
    <Modal title="New page" onClose={onClose} width="28rem" footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="new-page" variant="primary" busy={busy} disabled={!title.trim() || !finalSlug || taken}>Create page</Button></>}>
      <form id="new-page" className="grid gap-5" onSubmit={(event) => void submit(event)}>
        <Field label="Title" id={ids.title}><input id={ids.title} name="title" className="input" autoFocus required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} /></Field>
        <Field label="Address" id={ids.slug} error={taken ? "Another page already uses this address." : null} hint={`/${finalSlug}`}><input id={ids.slug} name="slug" className="input num" required maxLength={64} value={finalSlug} onChange={(event) => setSlug(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))} onBlur={() => { if (slug !== null) setSlug(slugify(slug)); }} /></Field>
        <Field label="Start from" id={ids.from}><select id={ids.from} className="input" value={from} onChange={(event) => setFrom(event.target.value)}><option value="">An empty page</option>{pages.map((page) => <option key={page.slug} value={page.slug}>A copy of {page.title}</option>)}</select></Field>
        {error && <p role="alert" className="text-[0.8125rem] text-warn">{error}</p>}
      </form>
    </Modal>
  );
}

function Directory() {
  const { canEdit, reloadStatus } = useAdmin();
  const route = useRoute();
  const pages = useApi("GET /api/pages");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "published" | "draft">("all");
  const creating = route.query.get("new") === "1";
  const list = pages.data ?? [];
  const shown = list.filter((page) => (filter === "all" || page.status === filter) && `${page.title} ${page.slug}`.toLowerCase().includes(query.trim().toLowerCase()));
  const remove = async (page: PageSummary) => {
    if (!(await confirmDialog({ title: `Delete ${page.title}?`, body: "The page and its revisions are removed for good.", confirmLabel: "Delete page", tone: "danger" }))) return;
    try { await api("DELETE /api/pages/:slug", { params: { slug: page.slug } }); pages.set((items) => items?.filter((item) => item.slug !== page.slug)); toast(`${page.title} deleted.`); reloadStatus(); } catch (error) { toast(errorMessage(error), "warn"); }
  };
  return (
    <>
      <PageHeader title="Pages" detail={pages.data && plural(list.length, "page")}>
        <Button variant="primary" icon={Plus} disabled={!canEdit} onClick={() => void navigate("/admin/pages?new=1")}>New page</Button>
      </PageHeader>
      <div className="mb-5 flex flex-wrap gap-2">
        <SearchInput value={query} onChange={setQuery} label="Search pages" className="w-full sm:w-72" />
        <Segmented label="Status" value={filter} onChange={setFilter} options={[{ value: "all", label: "All" }, { value: "published", label: "Live" }, { value: "draft", label: "Drafts" }]} />
      </div>
      {pages.error && !pages.data ? <ErrorState message={pages.error.message} onRetry={() => void pages.reload()} />
        : !pages.data ? <SkeletonGrid className="h-64" />
        : shown.length === 0 ? <Empty icon={FilePlus2} title={list.length === 0 ? "No pages yet" : "No matching pages"} body={list.length === 0 ? "Create the first one to get started." : "Try another search or status."} />
        : (
          <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {shown.map((page) => (
              <li key={page.slug} data-testid={`page-card-${page.slug}`} className="card card-link group relative overflow-hidden">
                <Wireframe types={page.sectionTypes} />
                <div className="flex items-start gap-3 border-t border-line p-4">
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-[0.9375rem] font-semibold"><Link href={`/admin/pages/${page.slug}`} className="after:absolute after:inset-0">{page.title}</Link></h2>
                    <p className="num truncate text-xs text-dim">{page.slug === "home" ? "/" : `/${page.slug}`}</p>
                    <p className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-soft"><StatusBadge status={page.status} pending={page.hasUnpublishedChanges} /><span>{plural(page.sectionCount, "section")}</span><span className="text-dim">{timeAgo(page.updatedAt)}</span></p>
                  </div>
                  <div className="flex flex-col items-center gap-1"><Ring value={page.launchScore} label={`Launch score ${page.launchScore} of 100`} />
                    {canEdit && page.slug !== "home" && <IconButton label={`Delete ${page.title}`} icon={Trash2} className="relative z-1" onClick={() => void remove(page)} />}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      {creating && pages.data && <NewPage pages={list} onClose={() => void navigate("/admin/pages", { replace: true })} />}
    </>
  );
}

export default function Pages() {
  const { segments } = useRoute();
  const slug = segments[1];
  if (!slug) return <Directory />;
  return <Suspense fallback={<div className="p-6"><SkeletonGrid /></div>}><Studio key={slug} slug={slug} /></Suspense>;
}
