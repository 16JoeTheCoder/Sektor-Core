import { evaluatePage, hydrateDefaults, missingTranslations, resolveLocalizedProps, sectionInstanceSchema, type FactValue, type PageDetail, type PageRevision, type PolicyCheck, type PolicyReport, type SectionInstance, type SectionSchema, type Seo } from "@sektor/core";
import { ArrowLeft, Braces, ChevronRight, Copy, History, Plus, Rocket, Save, Trash2 } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { FieldForm } from "../../fields/FieldForm";
import type { FormState } from "../../fields/context";
import { SortableList } from "../../fields/SortableList";
import { api, ApiFailure, errorMessage, isCode } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { confirmDialog, toast } from "../../lib/dialog";
import { pageUrl, plural } from "../../lib/format";
import { Link, useUnsavedGuard } from "../../lib/router";
import { useApi } from "../../lib/use-api";
import { NamedIcon } from "../../ui/icons";
import { Badge, Button, CharBar, CheckList, cx, Empty, ErrorState, Field, IconButton, JsonEditor, Modal, Ring, Segmented, Skeleton, StatusBadge } from "../../ui/kit";
import { AgentButton } from "../../ui/AgentButton";
import { SplitPane } from "../../ui/SplitPane";
import { PreviewPane } from "./PreviewPane";
import { Revisions } from "./Revisions";

interface Draft { title: string; seo: Seo; sections: SectionInstance[] }
const toDraft = (page: PageDetail): Draft => ({ title: page.title, seo: page.seo, sections: page.draftSections });
const sectionsSchema = z.array(sectionInstanceSchema).max(64);

function freshId(type: string, sections: SectionInstance[]): string {
  const used = new Set(sections.map((section) => section.id));
  for (let n = 1; ; n += 1) { const id = n === 1 ? type : `${type}-${n}`; if (!used.has(id)) return id; }
}
const sectionTitle = (section: SectionInstance): string => {
  for (const key of ["headline", "title", "name"]) { const value = section.props[key]; if (typeof value === "string" && value) return value; }
  return "";
};

function AddSection({ schemas, onAdd, onClose }: { schemas: SectionSchema[]; onAdd: (schema: SectionSchema) => void; onClose: () => void }) {
  return (
    <Modal title="Add a section" onClose={onClose} width="40rem">
      <ul className="grid gap-2 sm:grid-cols-2">
        {schemas.map((schema) => (
          <li key={schema.type}><button type="button" onClick={() => onAdd(schema)} className="card card-link flex h-full w-full items-start gap-3 p-3.5 text-left"><NamedIcon name={schema.icon} className="mt-0.5 shrink-0 text-sky" /><span><span className="block text-[0.8125rem] font-semibold">{schema.label}</span><span className="text-xs text-soft">{schema.description}</span></span></button></li>
        ))}
      </ul>
    </Modal>
  );
}

function SeoForm({ draft, url, disabled, onChange }: { draft: Draft; url: string; disabled: boolean; onChange: (patch: Partial<Draft>) => void }) {
  const ids = { title: useId(), seo: useId(), description: useId(), image: useId(), index: useId() };
  const seo = (patch: Partial<Seo>) => onChange({ seo: { ...draft.seo, ...patch } });
  return (
    <div className="grid gap-5">
      <Field label="Page title" id={ids.title} hint="Used in the admin and in page lists."><input id={ids.title} className="input" data-testid="field-/title" disabled={disabled} maxLength={120} value={draft.title} onChange={(event) => onChange({ title: event.target.value })} /></Field>
      <Field label="Search title" id={ids.seo}><input id={ids.seo} className="input" data-testid="field-/seo/title" disabled={disabled} maxLength={200} value={draft.seo.title} onChange={(event) => seo({ title: event.target.value })} /><CharBar label="Search title" length={draft.seo.title.length} min={30} max={60} /></Field>
      <Field label="Search description" id={ids.description}><textarea id={ids.description} className="input" rows={4} data-testid="field-/seo/description" disabled={disabled} maxLength={400} value={draft.seo.description} onChange={(event) => seo({ description: event.target.value })} /><CharBar label="Search description" length={draft.seo.description.length} min={70} max={160} /></Field>
      <div className="well p-4"><p className="num truncate text-xs text-soft">{url}</p><p className="mt-1 line-clamp-1 text-lg leading-6 text-accent">{draft.seo.title || draft.title}</p><p className="mt-1 line-clamp-2 text-[0.8125rem] text-soft">{draft.seo.description || "No description yet."}</p></div>
      <Field label="Sharing image address" id={ids.image}><input id={ids.image} className="input num" disabled={disabled} placeholder="/images/share.png" value={draft.seo.ogImage ?? ""} onChange={(event) => { const { ogImage: _previous, ...rest } = draft.seo; onChange({ seo: event.target.value ? { ...rest, ogImage: event.target.value } : rest }); }} /></Field>
      <div className="flex items-center justify-between gap-4"><label htmlFor={ids.index} className="label">Hide from search engines</label><input id={ids.index} type="checkbox" role="switch" className="switch" disabled={disabled} checked={draft.seo.noindex === true} onChange={(event) => seo({ noindex: event.target.checked })} /></div>
    </div>
  );
}

export default function Studio({ slug }: { slug: string }) {
  const { canEdit, setFocusMode, reloadStatus, i18n } = useAdmin();
  const multi = i18n.enabled && i18n.locales.length > 1;
  const [locale, setLocale] = useState(i18n.defaultLocale);
  useEffect(() => { if (!i18n.locales.some((item) => item.code === locale)) setLocale(i18n.defaultLocale); }, [i18n, locale]);
  const page = useApi("GET /api/pages/:slug", { params: { slug } });
  const manifest = useApi("GET /api/schemas");
  const factList = useApi("GET /api/settings/facts");
  const theme = useApi("GET /api/settings/theme");
  const pages = useApi("GET /api/pages");
  const posts = useApi("GET /api/blog");

  const [draft, setDraft] = useState<Draft | null>(null);
  const [base, setBase] = useState<PageDetail | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<"sections" | "page" | "json">("sections");
  const [pane, setPane] = useState<"fields" | "preview">("fields");
  const [busy, setBusy] = useState<"save" | "publish" | "restore" | null>(null);
  const [adding, setAdding] = useState(false);
  const [checksOpen, setChecksOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const [shown, setShown] = useState<PageRevision | null>(null);
  const [raw, setRaw] = useState<string | null>(null);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [blocked, setBlocked] = useState<PolicyReport | null>(null);
  const fields = useRef<HTMLDivElement>(null);

  useEffect(() => { setFocusMode(true); return () => setFocusMode(false); }, [setFocusMode]);
  const accept = useCallback((next: PageDetail) => { setBase(next); setDraft(toDraft(next)); }, []);
  // Wait for the fresh copy so editing never starts from a stale _rev.
  useEffect(() => { if (page.data && !page.loading && !base) { accept(page.data); setSelected(page.data.draftSections[0]?.id ?? null); } }, [page.data, page.loading, base, accept]);

  const dirty = useMemo(() => draft !== null && base !== null && JSON.stringify(draft) !== JSON.stringify(toDraft(base)), [draft, base]);
  useUnsavedGuard(dirty);

  const schemas = useMemo(() => manifest.data?.sections ?? [], [manifest.data]);
  const facts = useMemo<Record<string, FactValue>>(() => Object.fromEntries((factList.data ?? []).map((fact) => [fact.key, fact.value])), [factList.data]);
  const knownPaths = useMemo(() => ["/", "/blog", "/admin", "/llms.txt", ...(pages.data ?? []).map((item) => pageUrl(item.slug)), ...(posts.data ?? []).map((item) => `/blog/${item.slug}`)], [pages.data, posts.data]);
  const tokens = theme.data?.tokens ?? null;
  const settled = useDeferredValue(draft);
  const report = useMemo<PolicyReport | null>(() => {
    if (!settled || !tokens || schemas.length === 0 || !pages.data || !factList.data) return base?.report ?? null;
    return evaluatePage({ title: settled.title, seo: settled.seo, sections: settled.sections, schemas, facts, theme: tokens, knownPaths });
  }, [settled, tokens, schemas, facts, knownPaths, pages.data, factList.data, base]);

  const missing = useMemo(() => {
    const counts: Record<string, number> = {};
    if (!multi || !draft) return counts;
    for (const section of draft.sections) for (const gap of missingTranslations(section.props, i18n)) for (const code of gap.locales) counts[code] = (counts[code] ?? 0) + 1;
    return counts;
  }, [multi, draft, i18n]);
  const formLocale = useMemo(() => (multi ? { code: locale, defaultCode: i18n.defaultLocale, multi: true } : null), [multi, locale, i18n.defaultLocale]);

  const change = useCallback((patch: Partial<Draft>) => setDraft((current) => (current ? { ...current, ...patch } : current)), []);
  const setSections = useCallback((next: (sections: SectionInstance[]) => SectionInstance[]) => setDraft((current) => (current ? { ...current, sections: next(current.sections) } : current)), []);
  const updateSection = useCallback((id: string, apply: (state: FormState) => FormState) => setSections((sections) => sections.map((section) => {
    if (section.id !== id) return section;
    const next = apply({ props: section.props, bindings: section.bindings ?? {} });
    const { bindings: _previous, ...rest } = section;
    return { ...rest, props: next.props, ...(Object.keys(next.bindings).length > 0 ? { bindings: next.bindings } : {}) };
  })), [setSections]);

  const select = useCallback((id: string) => {
    setSelected(id);
    setTab("sections");
    setPane("fields");
    requestAnimationFrame(() => fields.current?.querySelector(`[data-section="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, []);
  const openCheck = (check: PolicyCheck) => {
    setChecksOpen(false);
    setBlocked(null);
    // "/sections/<index>/props/<pointer>"
    const [, root, index, , ...rest] = (check.path ?? "").split("/");
    const section = root === "sections" ? draft?.sections[Number(index)] : undefined;
    if (!section) { setTab("page"); setPane("fields"); return; }
    select(section.id);
    const pointer = `/${rest.join("/")}`;
    window.setTimeout(() => document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(`field-${pointer}`)}"]`)?.focus(), 350);
  };

  const fail = (error: unknown) => {
    if (isCode(error, "REV_CONFLICT")) setConflict(true);
    else if (isCode(error, "POLICY_BLOCKED") && isReport(error.details)) setBlocked(error.details);
    else toast(errorMessage(error), error instanceof ApiFailure && error.code === "INTERNAL" ? "bad" : "warn");
  };
  const put = (rev: number, value: Draft) => api("PUT /api/pages/:slug", { params: { slug }, body: { _rev: rev, title: value.title, draftSections: value.sections, seo: value.seo } });
  const done = (next: PageDetail, sent: Draft | null) => {
    setBase(next);
    // Keep anything typed while the request was in flight.
    setDraft((current) => (current && sent && current !== sent ? current : toDraft(next)));
    page.set(next);
    reloadStatus();
  };
  const save = async () => {
    if (!draft || !base || !canEdit || busy || jsonError) return;
    setBusy("save");
    try { done(await put(base._rev, draft), draft); toast("Draft saved."); } catch (error) { fail(error); } finally { setBusy(null); }
  };
  const publish = async () => {
    if (!draft || !base || busy || jsonError) return;
    setBusy("publish");
    try {
      let current = base;
      if (dirty) { current = await put(base._rev, draft); setBase(current); }
      done(await api("POST /api/pages/:slug/publish", { params: { slug }, body: { _rev: current._rev } }), draft);
      toast("Published. The live page is up to date.");
    } catch (error) { fail(error); } finally { setBusy(null); }
  };
  const restore = async (revision: PageRevision, live: boolean) => {
    if (dirty && !(await confirmDialog({ title: "Replace your unsaved changes?", body: "Restoring this revision overwrites the draft you are editing.", confirmLabel: "Replace draft", tone: "danger" }))) return;
    setBusy("restore");
    try {
      const next = await api("POST /api/pages/:slug/revisions/:rev/restore", { params: { slug, rev: revision.rev }, body: { publish: live } });
      done(next, null);
      setSelected(next.draftSections[0]?.id ?? null);
      toast(live ? `Revision ${revision.rev} is live.` : `Revision ${revision.rev} restored to the draft.`);
    } catch (error) { fail(error); } finally { setBusy(null); }
  };
  const resolveConflict = async (keepMine: boolean) => {
    setBusy("save");
    try {
      const latest = await api("GET /api/pages/:slug", { params: { slug } });
      done(keepMine && draft ? await put(latest._rev, draft) : latest, keepMine ? draft : null);
      setConflict(false);
      toast(keepMine ? "Your version is saved." : "Loaded the latest version.");
    } catch (error) { fail(error); } finally { setBusy(null); }
  };

  const shortcut = useRef(save);
  shortcut.current = save;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void shortcut.current(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const showRevision = useCallback((revision: PageRevision | null) => setShown(revision), []);

  if (page.error && !base) return <div className="p-6"><ErrorState message={page.error.message} onRetry={() => void page.reload()} /></div>;
  if (!draft || !base || !manifest.data) return <div role="status" className="grid h-[calc(100dvh-3.5rem)] gap-4 p-4 lg:grid-cols-[26rem_1fr]"><span className="sr-only">Loading the studio</span><Skeleton className="h-full" /><Skeleton className="hidden h-full lg:block" /></div>;

  const visibleSections = shown?.sections ?? draft.sections;
  const previewSections = multi ? resolveLocalizedProps(visibleSections, locale, i18n.defaultLocale) : visibleSections;
  const allowed = manifest.data.pages.find((item) => item.slug === slug)?.allowedSections;
  const addable = allowed ? schemas.filter((schema) => allowed.includes(schema.type)) : schemas;
  const contrast = report?.checks.find((check) => check.id === "contrast");
  const failing = report?.checks.filter((check) => check.status !== "pass").length ?? 0;

  return (
    <div data-testid="studio" className="flex h-[calc(100dvh-3.5rem)] flex-col">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-side px-3 py-2 sm:px-4">
        <Link href="/admin/pages" className="icon-btn" aria-label="Back to pages" title="Back to pages"><ArrowLeft size={18} aria-hidden /></Link>
        <div className="min-w-0 flex-1 max-sm:basis-[calc(100%-4rem)]"><h1 className="truncate font-display text-base leading-5 font-semibold tracking-tight">{draft.title || "Untitled"}</h1><p className="num truncate text-xs text-dim">{pageUrl(slug)}</p></div>
        <span className="hidden sm:block">{dirty ? <Badge tone="warn">Unsaved</Badge> : <StatusBadge status={base.status} pending={base.hasUnpublishedChanges} />}</span>
        {multi && (
          <div role="radiogroup" aria-label="Editing language" data-testid="locale-pill" className="inline-flex rounded-full border border-line bg-well p-0.5">
            {i18n.locales.map((item) => (
              <button key={item.code} type="button" role="radio" aria-checked={locale === item.code} data-locale={item.code} onClick={() => setLocale(item.code)}
                className={cx("relative inline-flex min-h-8 items-center gap-1 rounded-full px-3 text-xs font-semibold uppercase transition-colors", locale === item.code ? "bg-accent text-accent-ink" : "text-soft hover:text-ink")}
                title={missing[item.code] ? `${item.nativeLabel}: ${missing[item.code]} missing` : item.nativeLabel}>
                {item.code}
                {(missing[item.code] ?? 0) > 0 && <span data-testid={`locale-missing-${item.code}`} className="size-1.5 rounded-full bg-warn" aria-label={`${missing[item.code]} missing`} />}
              </button>
            ))}
          </div>
        )}
        {multi && (missing[locale] ?? 0) > 0 && (
          <AgentButton source="pages" label={`Translate ${draft.title} to ${locale.toUpperCase()}`} targetRef={`@page:${slug}`} focus={{ kind: "page", slug }}
            prompt={locale === "id" ? "/translate-id" : `Fill the ${missing[locale]} missing ${locale.toUpperCase()} texts on this page.`} testId="translate-with-agent">Translate with Agent</AgentButton>
        )}
        <AgentButton source="pages" label={`${draft.title || slug} page`} targetRef={selected ? `@page:${slug}#${selected}` : `@page:${slug}`} focus={{ kind: "page", slug, ...(selected ? { sectionId: selected } : {}) }} className="max-sm:hidden" />
        <div className="max-sm:mr-auto lg:hidden"><Segmented label="Studio view" value={pane} onChange={setPane} options={[{ value: "fields", label: "Fields" }, { value: "preview", label: "Preview" }]} /></div>
        <div className="flex gap-1.5 max-sm:[&_.btn_svg:not(.animate-spin)]:hidden">
          <IconButton label="Revisions" icon={History} testId="open-revisions" aria-expanded={history} onClick={() => { setHistory(!history); setPane("preview"); }} className="size-9!" />
          <Button testId="save-draft" icon={Save} busy={busy === "save"} disabled={!canEdit || !dirty || busy !== null || jsonError !== null} onClick={() => void save()}>Save<span className="hidden sm:inline -ml-1"> draft</span></Button>
          <Button testId="publish" variant="primary" icon={Rocket} busy={busy === "publish"} disabled={!canEdit || busy !== null || jsonError !== null || (!dirty && !base.hasUnpublishedChanges && base.status === "published")} onClick={() => void publish()}>Publish<span className="hidden sm:inline -ml-1"> page</span></Button>
        </div>
      </header>
      <SplitPane storageKey="sektor.split.studio" testId="studio-split" mobilePane={pane === "fields" ? "left" : "right"} leftLabel="Fields" rightLabel="Preview"
        left={<>
          <div className="flex items-center gap-2 border-b border-line px-3 py-2"><Segmented label="What to edit" value={tab} onChange={setTab} options={[{ value: "sections", label: "Sections" }, { value: "page", label: "Page and search" }, { value: "json", label: "JSON" }]} /><span className="num ml-auto text-xs text-dim">{draft.sections.length}</span></div>
          <div ref={fields} data-testid="studio-fields" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
            {tab === "page" && <div className="p-1"><SeoForm draft={draft} url={`${location.host}${pageUrl(slug)}`} disabled={!canEdit} onChange={change} /></div>}
            {tab === "json" && (
              <div className="grid gap-2 p-1">
                <JsonEditor label="All sections as JSON" rows={28} value={draft.sections} onChange={(value) => { const parsed = sectionsSchema.safeParse(value); if (parsed.success) { setJsonError(null); setSections(() => parsed.data); } else setJsonError(parsed.error.issues[0] ? `${parsed.error.issues[0].path.join("/")}: ${parsed.error.issues[0].message}` : "This does not match the section format."); }} />
                {jsonError && <p role="alert" className="text-xs text-[#fbc565]">{jsonError}</p>}
              </div>
            )}
            {tab === "sections" && (
              <>
                {draft.sections.length === 0 && <Empty icon={Plus} title="This page is empty" body="Add a section to start building it." />}
                <SortableList ids={draft.sections.map((section) => section.id)} labels={draft.sections.map((section) => schemas.find((schema) => schema.type === section.type)?.label ?? section.type)} disabled={!canEdit} className="grid gap-2"
                  onReorder={(order) => setSections((sections) => order.flatMap((index) => sections[index] ?? []))}>
                  {(index, handle) => {
                    const section = draft.sections[index];
                    if (!section) return null;
                    const schema = schemas.find((item) => item.type === section.type);
                    const open = selected === section.id;
                    const label = schema?.label ?? section.type;
                    const issues = report?.checks.filter((check) => check.status !== "pass" && check.path?.startsWith(`/sections/${index}/`)) ?? [];
                    const prefix = `/sections/${index}/props`;
                    const errors = Object.fromEntries(issues.filter((check) => check.path?.startsWith(`${prefix}/`)).map((check) => [check.path!.slice(prefix.length), check.detail]));
                    return (
                      <article data-section={section.id} className={cx("scroll-mt-2 rounded-xl border bg-side transition-colors", open ? "border-blue/70" : "border-line hover:border-edge")}>
                        <div className="flex items-center gap-1 py-1.5 pr-1.5 pl-2">
                          {handle.grip}
                          <button type="button" aria-expanded={open} onClick={() => setSelected(open ? null : section.id)} className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 text-left">
                            <NamedIcon name={schema?.icon ?? "Box"} className={cx("shrink-0", open ? "text-sky" : "text-dim")} />
                            <span className="min-w-0 flex-1"><span className="flex items-center gap-2 text-[0.8125rem] font-semibold">{label}{issues.length > 0 && <span className="size-1.5 rounded-full bg-warn" title={plural(issues.length, "issue")} />}</span><span className="block truncate text-xs text-dim">{sectionTitle(section) || section.id}</span></span>
                            <ChevronRight size={16} className={cx("shrink-0 text-dim transition-transform", open && "rotate-90")} aria-hidden />
                          </button>
                        </div>
                        {open && (
                          <div className="border-t border-line p-4">
                            <div className="-mt-1.5 mb-4 flex items-center gap-0.5 border-b border-line/60 pb-2">
                              {handle.buttons}
                              <IconButton label={`Duplicate ${label}`} icon={Copy} disabled={!canEdit} onClick={() => { const copy = { ...structuredClone(section), id: freshId(section.type, draft.sections) }; setSections((sections) => sections.toSpliced(index + 1, 0, copy)); select(copy.id); }} />
                              <IconButton label={`${raw === section.id ? "Hide" : "Show"} JSON`} icon={Braces} aria-pressed={raw === section.id} onClick={() => setRaw(raw === section.id ? null : section.id)} />
                              <AgentButton source="pages" label={`${label} on ${draft.title || slug}`} targetRef={`@page:${slug}#${section.id}`} focus={{ kind: "page", slug, sectionId: section.id }} className="ml-auto" testId={`agent-section-${section.id}`}>Agent</AgentButton>
                              <IconButton label={`Delete ${label}`} icon={Trash2} disabled={!canEdit} onClick={() => { setSections((sections) => sections.filter((item) => item.id !== section.id)); setSelected(draft.sections[index + 1]?.id ?? draft.sections[index - 1]?.id ?? null); }} />
                            </div>
                            {raw === section.id && <div className="mb-5"><JsonEditor label={`${label} properties as JSON`} value={section.props} onChange={(value) => { if (typeof value === "object" && value !== null && !Array.isArray(value)) updateSection(section.id, (state) => ({ ...state, props: value as Record<string, unknown> })); }} /></div>}
                            {schema ? <FieldForm fields={schema.fields} props={section.props} bindings={section.bindings} onChange={(apply) => updateSection(section.id, apply)} facts={factList.data ?? []} theme={tokens} bindable errors={errors} disabled={!canEdit} locale={formLocale} /> : <p className="text-[0.8125rem] text-soft">The type "{section.type}" is not in the schema. Edit it as JSON or delete it.</p>}
                          </div>
                        )}
                      </article>
                    );
                  }}
                </SortableList>
                <Button icon={Plus} disabled={!canEdit} onClick={() => setAdding(true)} className="mt-3 w-full">Add section</Button>
              </>
            )}
          </div>
        </>}
        right={<>
          <PreviewPane leftInset slug={slug} sections={previewSections} facts={facts} theme={tokens} selectedId={shown ? null : selected} onSelect={select} status={
            <>
              {contrast && <Badge tone={contrast.status === "pass" ? "ok" : contrast.status === "warn" ? "warn" : "bad"}>APCA {contrast.status === "pass" ? "passes" : "needs work"}</Badge>}
              {report && <button type="button" onClick={() => setChecksOpen(true)} className="chip h-9 pl-1!" aria-label={`Policy score ${report.score} of 100. Show checks.`}><Ring value={report.score} size={28} stroke={3} label=""><span className="text-2xs">{report.score}</span></Ring>{failing === 0 ? "All checks pass" : plural(failing, "issue")}</button>}
            </>
          } />
          {history && <Revisions slug={slug} version={base._rev} draft={draft.sections} schemas={schemas} busy={busy === "restore"} canEdit={canEdit} onShow={showRevision} onRestore={(revision, live) => void restore(revision, live)} onClose={() => setHistory(false)} />}
        </>}
      />
      {adding && <AddSection schemas={addable} onClose={() => setAdding(false)} onAdd={(schema) => { const section: SectionInstance = { id: freshId(schema.type, draft.sections), type: schema.type, props: hydrateDefaults(schema.fields) }; setSections((sections) => [...sections, section]); setAdding(false); select(section.id); }} />}
      {checksOpen && report && <Modal title={`Policy score ${report.score}`} description={report.passed ? "This page can be published." : "Fix the failed checks before publishing."} onClose={() => setChecksOpen(false)}><CheckList checks={report.checks} onOpen={openCheck} /></Modal>}
      {blocked && <Modal title="This page can't be published yet" description="Your draft is saved. Fix these checks, then publish again." onClose={() => setBlocked(null)}><CheckList checks={blocked.checks.filter((check) => check.status === "fail")} onOpen={openCheck} /></Modal>}
      {conflict && <Modal title="This page changed while you were editing" width="28rem" onClose={() => setConflict(false)} footer={<><Button busy={busy === "save"} onClick={() => void resolveConflict(false)}>Load the latest</Button><Button variant="primary" busy={busy === "save"} onClick={() => void resolveConflict(true)}>Keep my version</Button></>}><p className="text-soft">Someone else, or an agent, saved a newer version. Loading it discards your edits. Keeping yours saves on top of it, and the other version stays in the revisions.</p></Modal>}
    </div>
  );
}

const isReport = (value: unknown): value is PolicyReport => typeof value === "object" && value !== null && "checks" in value && Array.isArray(value.checks);
