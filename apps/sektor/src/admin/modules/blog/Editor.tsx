import { evaluatePost, type BlogInput, type BlogPost, type PolicyReport } from "@sektor/core";
import { ArrowLeft, Bold, Code, Eye, Heading2, ImagePlus, Italic, Link2, List, ListOrdered, Maximize, Quote, Rocket, Save, X, type LucideIcon } from "lucide-react";
import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react";
import { renderMarkdown } from "../../../components/markdown";
import { MediaPicker } from "../../fields/MediaPicker";
import { api, errorMessage, isCode } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { toast } from "../../lib/dialog";
import { formatNumber, slugify } from "../../lib/format";
import { Link, navigate, useUnsavedGuard } from "../../lib/router";
import { useApi } from "../../lib/use-api";
import { AgentButton } from "../../ui/AgentButton";
import { Badge, Button, CharBar, CheckList, cx, ErrorState, Field, IconButton, Modal, Ring, Segmented, Skeleton, StatusBadge } from "../../ui/kit";

const toInput = (post: BlogPost): BlogInput => ({ slug: post.slug, title: post.title, excerpt: post.excerpt, body: post.body, cover: post.cover, tags: post.tags, author: post.author, seo: post.seo });
const isReport = (value: unknown): value is PolicyReport => typeof value === "object" && value !== null && "checks" in value && Array.isArray(value.checks);
type Tool = { label: string; icon: LucideIcon; wrap?: [string, string, string]; line?: string };
const TOOLS: Tool[] = [
  { label: "Heading", icon: Heading2, line: "## " }, { label: "Bold", icon: Bold, wrap: ["**", "**", "bold text"] }, { label: "Italic", icon: Italic, wrap: ["_", "_", "italic text"] }, { label: "Link", icon: Link2, wrap: ["[", "](https://)", "link text"] },
  { label: "Bulleted list", icon: List, line: "- " }, { label: "Numbered list", icon: ListOrdered, line: "1. " }, { label: "Quote", icon: Quote, line: "> " }, { label: "Code", icon: Code, wrap: ["`", "`", "code"] },
];

export default function Editor({ slug }: { slug: string }) {
  const { canEdit, setFocusMode } = useAdmin();
  const resource = useApi("GET /api/blog/:slug", { params: { slug } });
  const ids = { slug: useId(), excerpt: useId(), tags: useId(), author: useId(), seoTitle: useId(), seoDescription: useId() };
  const [base, setBase] = useState<BlogPost | null>(null);
  const [draft, setDraft] = useState<BlogInput | null>(null);
  const [tagText, setTagText] = useState("");
  const [side, setSide] = useState<"preview" | "details">("details");
  const [zen, setZen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [pane, setPane] = useState<"write" | "preview" | "details">("write");
  const [picking, setPicking] = useState<"cover" | "body" | null>(null);
  const [busy, setBusy] = useState<"save" | "publish" | null>(null);
  const [conflict, setConflict] = useState(false);
  const [blocked, setBlocked] = useState<PolicyReport | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  useEffect(() => { setFocusMode(true); return () => setFocusMode(false); }, [setFocusMode]);
  const accept = useCallback((post: BlogPost) => { setBase(post); setDraft(toInput(post)); setTagText(post.tags.join(", ")); }, []);
  useEffect(() => { if (resource.data && !resource.loading && !base) accept(resource.data); }, [resource.data, resource.loading, base, accept]);
  const dirty = useMemo(() => base !== null && draft !== null && JSON.stringify(toInput(base)) !== JSON.stringify(draft), [base, draft]);
  useUnsavedGuard(dirty);
  const settled = useDeferredValue(draft);
  const html = useMemo(() => (settled ? renderMarkdown(settled.body) : ""), [settled]);
  const report = useMemo(() => (settled ? evaluatePost(settled) : null), [settled]);

  const change = (patch: Partial<BlogInput>) => setDraft((current) => (current ? { ...current, ...patch } : current));
  const write = async (rev: number, value: BlogInput) => api("PUT /api/blog/:slug", { params: { slug }, body: { _rev: rev, ...value, slug: slugify(value.slug) || slug } });
  const settle = (post: BlogPost, sent: BlogInput) => {
    setBase(post);
    setDraft((current) => (current && current !== sent ? current : toInput(post)));
    resource.set(post);
    if (post.slug !== slug) void navigate(`/admin/blog/${post.slug}`, { replace: true, force: true });
  };
  const fail = (error: unknown) => { if (isCode(error, "REV_CONFLICT")) setConflict(true); else if (isCode(error, "POLICY_BLOCKED") && isReport(error.details)) setBlocked(error.details); else toast(errorMessage(error), "warn"); };
  const save = async () => {
    if (!draft || !base || !canEdit || busy || !draft.title.trim()) return;
    setBusy("save");
    try { settle(await write(base._rev, draft), draft); toast(base.status === "published" ? "Saved. The live post is updated." : "Draft saved."); } catch (error) { fail(error); } finally { setBusy(null); }
  };
  const publish = async (unpublish: boolean) => {
    if (!draft || !base || busy) return;
    setBusy("publish");
    try {
      const saved = dirty ? await write(base._rev, draft) : base;
      if (dirty) setBase(saved);
      settle(await api("POST /api/blog/:slug/publish", { params: { slug: saved.slug }, body: { _rev: saved._rev, unpublish } }), draft);
      toast(unpublish ? "Post is a draft again." : "Post published.");
    } catch (error) { fail(error); } finally { setBusy(null); }
  };
  const resolve = async (mine: boolean) => {
    setBusy("save");
    try {
      const latest = await api("GET /api/blog/:slug", { params: { slug } });
      if (mine && draft) settle(await write(latest._rev, draft), draft); else accept(latest);
      setConflict(false);
    } catch (error) { fail(error); } finally { setBusy(null); }
  };
  const shortcut = useRef(save);
  shortcut.current = save;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") { event.preventDefault(); void shortcut.current(); }
      // Zen Mode: Cmd/Ctrl+Shift+Z, Escape leaves it.
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "z") { event.preventDefault(); setZen((on) => !on); }
      if (event.key === "Escape") setZen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const replaceRange = (start: number, end: number, text: string, from: number, to: number) => {
    if (!draft) return;
    change({ body: draft.body.slice(0, start) + text + draft.body.slice(end) });
    requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(from, to); });
  };
  const applyTool = (tool: Tool) => {
    const node = area.current;
    if (!node || !draft) return;
    const { selectionStart: start, selectionEnd: end } = node;
    if (tool.wrap) {
      const [open, close, sample] = tool.wrap;
      const inner = draft.body.slice(start, end) || sample;
      replaceRange(start, end, open + inner + close, start + open.length, start + open.length + inner.length);
    } else if (tool.line) {
      const lineStart = draft.body.lastIndexOf("\n", start - 1) + 1;
      const block = draft.body.slice(lineStart, end).split("\n").map((line, i) => (tool.line === "1. " ? `${i + 1}. ${line}` : tool.line + line)).join("\n");
      replaceRange(lineStart, end, block, lineStart + block.length, lineStart + block.length);
    }
  };

  if (resource.error && !base) return <div className="p-6"><ErrorState message={resource.error.message} onRetry={() => void resource.reload()} /></div>;
  if (!draft || !base) return <div role="status" className="grid h-[calc(100dvh-3.5rem)] gap-4 p-4 lg:grid-cols-2"><span className="sr-only">Loading the editor</span><Skeleton className="h-full" /><Skeleton className="hidden h-full lg:block" /></div>;

  const words = draft.body.split(/\s+/).filter(Boolean).length;
  const searchTitle = draft.seo.title || draft.title;
  const searchText = draft.seo.description || draft.excerpt;
  const live = base.status === "published";
  const view = pane === "write" ? side : pane;

  return (
    <div data-testid="blog-editor" data-zen={zen || undefined} className={cx("flex flex-col", zen ? "fixed inset-0 z-40 bg-card" : "h-[calc(100dvh-3.5rem)]")}>
      {zen && (
        <div className="flex items-center gap-3 px-5 py-2 text-xs text-dim" data-testid="zen-bar">
          <span>Zen Mode</span><span className="num">{formatNumber(words)} words</span>{dirty && <Badge tone="warn">Unsaved</Badge>}
          <button type="button" className="chip ml-auto" onClick={() => setZen(false)}>Exit <kbd className="num">Esc</kbd></button>
        </div>
      )}
      <header className={cx(zen && "hidden", "flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-side px-3 py-2 sm:px-4")}>
        <Link href="/admin/blog" className="icon-btn" aria-label="Back to posts" title="Back to posts"><ArrowLeft size={18} aria-hidden /></Link>
        <div className="min-w-0 flex-1 basis-28"><h1 className="truncate font-display text-base leading-5 font-semibold tracking-tight">{draft.title || "Untitled"}</h1><p className="num truncate text-xs text-dim">/blog/{draft.slug}</p></div>
        <span className="hidden sm:block">{dirty ? <Badge tone="warn">Unsaved</Badge> : <StatusBadge status={base.status} />}</span>
        {report && <Ring value={report.score} size={36} stroke={3.5} label={`SEO score ${report.score} of 100`} />}
        <div className="flex gap-1.5">
          {live && <Button disabled={!canEdit || busy !== null} onClick={() => void publish(true)} className="hidden md:inline-flex">Unpublish</Button>}
          <Button testId="save-draft" variant={live ? "primary" : "plain"} icon={Save} busy={busy === "save"} disabled={!canEdit || !dirty || busy !== null || !draft.title.trim()} onClick={() => void save()}>{live ? "Update post" : "Save draft"}</Button>
          {!live && <Button testId="publish" variant="primary" icon={Rocket} busy={busy === "publish"} disabled={!canEdit || busy !== null || !draft.title.trim() || !draft.body.trim()} onClick={() => void publish(false)}>Publish<span className="hidden sm:inline -ml-1"> post</span></Button>}
        </div>
        <Button icon={Eye} onClick={() => setPreviewOpen(true)} testId="blog-preview">Preview</Button>
        <IconButton label="Zen Mode (Ctrl+Shift+Z)" icon={Maximize} onClick={() => setZen(true)} testId="zen-toggle" />
        <AgentButton source="blog" label={draft.title || slug} targetRef={`@blog:${slug}`} focus={{ kind: "blog", slug }} className="max-sm:hidden" />
        <div className="w-full lg:hidden"><Segmented label="Editor view" value={pane} onChange={setPane} options={[{ value: "write", label: "Write" }, { value: "preview", label: "Preview" }, { value: "details", label: "Search and details" }]} /></div>
      </header>
      <div className={cx("grid min-h-0 flex-1", zen ? "" : "lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]")}>
        <section aria-label="Write" className={cx("min-h-0 min-w-0 flex-col border-line bg-card lg:flex", !zen && "lg:border-r", pane === "write" || zen ? "flex" : "hidden", zen && "mx-auto w-full max-w-3xl")}>
          <div className={cx("border-b border-line px-5 pt-4 pb-3", zen && "border-0 pt-10")}><input aria-label="Post title" data-testid="field-/title" className="w-full bg-transparent font-display text-2xl font-semibold tracking-[-0.03em] outline-none placeholder:text-dim" placeholder="Post title" maxLength={160} disabled={!canEdit} value={draft.title} onChange={(event) => change({ title: event.target.value })} /></div>
          <div role="toolbar" aria-label="Formatting" className={cx(zen && "hidden", "flex flex-wrap items-center gap-0.5 border-b border-line px-3 py-1.5")}>
            {TOOLS.map((tool) => <IconButton key={tool.label} label={tool.label} icon={tool.icon} disabled={!canEdit} onClick={() => applyTool(tool)} />)}
            <IconButton label="Insert image" icon={ImagePlus} disabled={!canEdit} onClick={() => setPicking("body")} />
            <span className="num ml-auto pr-2 text-xs text-dim">{formatNumber(words)} words</span>
          </div>
          <textarea ref={area} data-testid="field-/body" aria-label="Post body in Markdown" disabled={!canEdit} value={draft.body} onChange={(event) => change({ body: event.target.value })} placeholder="Write in Markdown" spellCheck className={cx("min-h-0 flex-1 resize-none overscroll-contain bg-transparent px-5 py-5 text-ink outline-none placeholder:text-dim focus-visible:shadow-[inset_2px_0_0_var(--adm-accent)]", zen ? "font-sans text-[1.0625rem] leading-8" : "font-mono text-[0.875rem] leading-7")} />
        </section>
        <section aria-label="SEO inspector and preview" className={cx("min-h-0 min-w-0 flex-col", zen ? "hidden" : "lg:flex", pane === "write" ? "hidden" : "flex")}>
          <div className="hidden border-b border-line px-4 py-2 lg:block"><Segmented label="Right pane" value={side} onChange={(next) => { setSide(next); if (pane !== "write") setPane(next); }} options={[{ value: "details", label: "SEO inspector" }, { value: "preview", label: "Live preview" }]} /></div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5 sm:p-8">
            {view === "preview" ? (
              <article className="mx-auto max-w-2xl">
                {draft.cover?.url && <img src={draft.cover.url} alt={draft.cover.alt} className="checker mb-8 aspect-2/1 w-full rounded-xl border border-line object-cover" style={{ objectPosition: `${(draft.cover.focalX ?? 0.5) * 100}% ${(draft.cover.focalY ?? 0.5) * 100}%` }} />}
                <p className="font-display text-4xl leading-[1.08] font-semibold tracking-[-0.035em] text-balance">{draft.title || "Untitled"}</p>
                {draft.excerpt && <p className="mt-4 text-lg leading-7 text-soft">{draft.excerpt}</p>}
                <div className="prose mt-8" dangerouslySetInnerHTML={{ __html: html || "<p>Nothing written yet.</p>" }} />
              </article>
            ) : (
              <div className="mx-auto grid max-w-2xl gap-6">
                <section aria-label="Search result preview" className="well p-5"><p className="num truncate text-xs text-soft">{location.host}/blog/{draft.slug}</p><p className="mt-1.5 line-clamp-1 text-xl leading-7 text-accent">{searchTitle || "Untitled"}</p><p className="mt-1 line-clamp-2 text-sm text-soft">{searchText || "No description yet."}</p></section>
                <Field label="Search title" id={ids.seoTitle}><input id={ids.seoTitle} data-testid="field-/seo/title" className="input" maxLength={200} disabled={!canEdit} value={draft.seo.title} onChange={(event) => change({ seo: { ...draft.seo, title: event.target.value } })} /><CharBar label="Search title" length={searchTitle.length} min={30} max={60} /></Field>
                <Field label="Search description" id={ids.seoDescription}><textarea id={ids.seoDescription} data-testid="field-/seo/description" className="input" rows={3} maxLength={400} disabled={!canEdit} value={draft.seo.description} onChange={(event) => change({ seo: { ...draft.seo, description: event.target.value } })} /><CharBar label="Search description" length={searchText.length} min={70} max={160} /></Field>
                <div className="grid gap-1.5"><p className="label">Cover</p>
                  {draft.cover?.url ? <div className="well overflow-hidden"><img src={draft.cover.url} alt="" className="checker h-44 w-full object-cover" style={{ objectPosition: `${(draft.cover.focalX ?? 0.5) * 100}% ${(draft.cover.focalY ?? 0.5) * 100}%` }} /><div className="flex flex-wrap items-center gap-2 p-3"><input className="input min-w-40 flex-1" aria-label="Cover alt text" placeholder="Alt text" maxLength={300} disabled={!canEdit} value={draft.cover.alt} onChange={(event) => { if (draft.cover) change({ cover: { ...draft.cover, alt: event.target.value } }); }} /><Button disabled={!canEdit} onClick={() => setPicking("cover")}>Replace</Button><IconButton label="Remove cover" icon={X} disabled={!canEdit} onClick={() => change({ cover: null })} /></div></div>
                    : <button type="button" disabled={!canEdit} onClick={() => setPicking("cover")} className="flex min-h-28 items-center justify-center gap-2.5 rounded-lg border border-dashed border-edge text-[0.8125rem] font-medium text-soft transition-colors hover:border-blue hover:text-ink"><ImagePlus size={18} aria-hidden />Choose a cover</button>}</div>
                <Field label="Summary" id={ids.excerpt} hint="Shown in post lists and under the title."><textarea id={ids.excerpt} data-testid="field-/excerpt" className="input" rows={3} maxLength={400} disabled={!canEdit} value={draft.excerpt} onChange={(event) => change({ excerpt: event.target.value })} /></Field>
                <div className="grid gap-5 sm:grid-cols-2">
                  <Field label="Address" id={ids.slug}><input id={ids.slug} className="input num" maxLength={64} disabled={!canEdit} value={draft.slug} onChange={(event) => change({ slug: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })} /></Field>
                  <Field label="Author" id={ids.author}><input id={ids.author} className="input" maxLength={80} disabled={!canEdit} value={draft.author} onChange={(event) => change({ author: event.target.value })} /></Field>
                </div>
                <Field label="Tags" id={ids.tags} hint="Separate tags with commas."><input id={ids.tags} className="input" disabled={!canEdit} value={tagText} onChange={(event) => { setTagText(event.target.value); change({ tags: [...new Set(event.target.value.split(",").map((tag) => tag.trim().slice(0, 40)).filter(Boolean))].slice(0, 12) }); }} /></Field>
                {report && <section><h2 className="label mb-1">SEO checks</h2><CheckList checks={report.checks} /></section>}
              </div>
            )}
          </div>
        </section>
      </div>
      {previewOpen && (
        <Modal title="Preview" description={`/blog/${draft.slug}`} onClose={() => setPreviewOpen(false)} width="52rem" testId="blog-preview-modal">
          <article className="mx-auto max-w-2xl">
            {draft.cover?.url && <img src={draft.cover.url} alt={draft.cover.alt} className="checker mb-6 aspect-2/1 w-full rounded-[var(--adm-r-lg)] border border-line object-cover" />}
            <p className="font-display text-3xl leading-[1.1] font-semibold tracking-[-0.03em] text-balance">{draft.title || "Untitled"}</p>
            {draft.excerpt && <p className="mt-3 text-lg leading-7 text-soft">{draft.excerpt}</p>}
            <div className="prose mt-6" dangerouslySetInnerHTML={{ __html: html || "<p>Nothing written yet.</p>" }} />
          </article>
        </Modal>
      )}
      {picking && <MediaPicker onClose={() => setPicking(null)} onPick={(media) => {
        if (picking === "cover") change({ cover: media });
        else { const at = area.current?.selectionStart ?? draft.body.length; const text = `![${media.alt.replace(/[[\]]/g, "")}](${media.url})`; replaceRange(at, at, text, at + text.length, at + text.length); }
        setPicking(null);
      }} />}
      {blocked && <Modal title="This post can't be published yet" description="Your draft is saved. Fix these checks, then publish again." onClose={() => setBlocked(null)} footer={<Button variant="primary" onClick={() => { setBlocked(null); setSide("details"); if (pane !== "write" || !window.matchMedia("(min-width: 64rem)").matches) setPane("details"); }}>Open details</Button>}><CheckList checks={blocked.checks.filter((check) => check.status === "fail")} /></Modal>}
      {conflict && <Modal title="This post changed while you were writing" width="28rem" onClose={() => setConflict(false)} footer={<><Button busy={busy === "save"} onClick={() => void resolve(false)}>Load the latest</Button><Button variant="primary" busy={busy === "save"} onClick={() => void resolve(true)}>Keep my version</Button></>}><p className="text-soft">A newer version was saved elsewhere. Loading it discards your edits. Keeping yours replaces it.</p></Modal>}
    </div>
  );
}
