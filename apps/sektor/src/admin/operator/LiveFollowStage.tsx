import type { AgentFocusTarget, FactValue, InspectResultMessage, PageDetail, RepoFilePayload, RepoTreeEntry, TargetPickedMessage, ThemeTokens } from "@sektor/core";
import { Code2, Crosshair, Eye, FileCode, LayoutPanelTop, Radar, Undo2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { PreviewPane, type PreviewCommand } from "../modules/studio/PreviewPane";
import { Badge, cx, Empty, SearchInput } from "../ui/kit";

export type StageTab = "preview" | "active" | "repo";
export const tabFor = (focus: AgentFocusTarget | null): StageTab => (!focus ? "preview" : focus.kind === "repo" ? "repo" : focus.kind === "page" ? "preview" : "active");

interface ActiveData { kind: AgentFocusTarget["kind"]; rows: { key: string; cells: string[] }[]; headers: string[]; title: string }

/** Loads a compact table for the record the agent is touching, so the stage can highlight it. */
async function loadActive(focus: AgentFocusTarget): Promise<ActiveData> {
  switch (focus.kind) {
    case "stock": {
      const { items } = await api("GET /api/sectors/stock-manager/items");
      return { kind: "stock", title: "Stock Manager", headers: ["SKU", "Name", "Qty", "Low at"], rows: items.map((item) => ({ key: item.sku, cells: [item.sku, item.name, String(item.qty), String(item.lowStockThreshold)] })) };
    }
    case "sector": {
      if (!focus.slug) {
        const reg = await api("GET /api/sectors/registry");
        return { kind: "sector", title: "Sectors store", headers: ["Sector", "Tier", "Installed"], rows: reg.sectors.map((s) => ({ key: s.slug, cells: [s.name, s.tier, s.installed ? "yes" : "no"] })) };
      }
      const list = await api("GET /api/modules/:slug/records", { params: { slug: focus.slug }, query: { limit: 50 } });
      const keys = Object.keys(list.records[0]?.data ?? {}).slice(0, 3);
      return { kind: "sector", title: focus.slug, headers: ["Record", ...keys], rows: list.records.map((r) => ({ key: r.id, cells: [r.id, ...keys.map((k) => String((r.data as Record<string, unknown>)[k] ?? ""))] })) };
    }
    case "media": {
      const media = await api("GET /api/media");
      return { kind: "media", title: "Media library", headers: ["Asset", "Alt text", "Size"], rows: media.assets.map((a) => ({ key: a.id, cells: [a.filename, a.alt || "(no alt)", a.width ? `${a.width}×${a.height}` : ""] })) };
    }
    case "blog": {
      const posts = await api("GET /api/blog");
      return { kind: "blog", title: "Blog", headers: ["Post", "Status"], rows: posts.map((p) => ({ key: p.slug, cells: [p.title, p.status] })) };
    }
    case "redirects": {
      const rules = await api("GET /api/sectors/redirects-manager/rules");
      return { kind: "redirects", title: "Redirects", headers: ["From", "To", "Hits"], rows: rules.map((r) => ({ key: r.from, cells: [r.from, `${r.status} → ${r.to}`, String(r.hits)] })) };
    }
    case "webhooks": {
      const hooks = await api("GET /api/sectors/webhooks-automation/hooks");
      return { kind: "webhooks", title: "Webhooks", headers: ["Hook", "Events"], rows: hooks.map((h) => ({ key: h.id, cells: [h.name, h.events.join(", ")] })) };
    }
    default: {
      if (focus.slug === "languages") {
        const cfg = await api("GET /api/settings/i18n");
        return { kind: "settings", title: "Languages", headers: ["Code", "Language", "Default"], rows: cfg.locales.map((l) => ({ key: l.code, cells: [l.code, l.nativeLabel, l.code === cfg.defaultLocale ? "yes" : ""] })) };
      }
      const facts = await api("GET /api/settings/facts");
      return { kind: "settings", title: "Facts", headers: ["Key", "Value"], rows: facts.map((f) => ({ key: f.key, cells: [f.key, String(f.value)] })) };
    }
  }
}

function ActiveTab({ focus, refresh }: { focus: AgentFocusTarget | null; refresh: number }) {
  const [data, setData] = useState<ActiveData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const table = useRef<HTMLDivElement>(null);
  const highlight = focus?.recordId ?? focus?.fieldPath ?? focus?.slug ?? null;
  useEffect(() => {
    if (!focus || focus.kind === "page" || focus.kind === "repo") return;
    let alive = true;
    loadActive(focus).then((next) => { if (alive) { setData(next); setError(null); } }, (e: unknown) => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  }, [focus?.kind, focus?.slug, refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!highlight) return;
    requestAnimationFrame(() => table.current?.querySelector(`[data-row="${CSS.escape(highlight)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  }, [highlight, data]);
  if (!focus || focus.kind === "page" || focus.kind === "repo") return <Empty icon={LayoutPanelTop} title="Nothing open yet" body="When the agent reads or edits a record, SKU, image or setting, it opens here." />;
  if (error) return <p className="p-4 text-sm text-warn">{error}</p>;
  if (!data) return <div className="skeleton m-4 h-48" aria-hidden />;
  return (
    <div ref={table} className="min-h-0 flex-1 overflow-auto p-3" data-testid={`active-tab-${data.kind}`}>
      <p className="mb-2 text-xs font-semibold tracking-wider text-dim uppercase">{data.title}</p>
      <table className="table">
        <thead><tr>{data.headers.map((h) => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {data.rows.map((row) => {
            const hit = highlight !== null && (row.key === highlight || row.cells[0] === highlight);
            return (
              <tr key={row.key} data-row={row.key} data-highlighted={hit || undefined} className={cx(hit && "[&>td]:bg-[var(--adm-accent-soft)]")}>
                {row.cells.map((cell, i) => <td key={i} className={cx(i === 0 && "num font-medium", hit && i === 0 && "text-accent")}>{cell}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RepoExplorer({ focus }: { focus: AgentFocusTarget | null }) {
  const [entries, setEntries] = useState<RepoTreeEntry[]>([]);
  const [query, setQuery] = useState("");
  const [path, setPath] = useState<string | null>(null);
  const [file, setFile] = useState<RepoFilePayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lineRef = useRef<HTMLDivElement>(null);
  useEffect(() => { api("GET /api/repo/tree").then((tree) => setEntries(tree.entries.filter((e) => e.type === "blob")), (e: unknown) => setError(errorMessage(e))); }, []);
  useEffect(() => { if (focus?.kind === "repo" && focus.filePath) setPath(focus.filePath); }, [focus?.filePath, focus?.kind]);
  useEffect(() => {
    if (!path) return;
    const start = focus?.filePath === path && focus.line ? Math.max(1, focus.line - 40) : 1;
    api("GET /api/repo/file", { query: { path, start, end: start + 399 } }).then((next) => { setFile(next); setError(null); }, (e: unknown) => setError(errorMessage(e)));
  }, [path, focus?.line, focus?.filePath]);
  useEffect(() => { requestAnimationFrame(() => lineRef.current?.querySelector("[data-hit]")?.scrollIntoView({ block: "center" })); }, [file]);
  const shown = useMemo(() => entries.filter((e) => !query || e.path.toLowerCase().includes(query.toLowerCase())).slice(0, 300), [entries, query]);
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(10rem,16rem)_1fr]" data-testid="repo-explorer">
      <div className="flex min-h-0 flex-col border-r border-line">
        <div className="p-2"><SearchInput value={query} onChange={setQuery} label="Filter files" /></div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
          {shown.map((e) => (
            <li key={e.path}>
              <button type="button" onClick={() => setPath(e.path)} title={e.path}
                className={cx("flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs", e.path === path ? "adm-nav-active" : "text-soft hover:bg-raised")}>
                <FileCode size={12} className="shrink-0 text-dim" aria-hidden />
                <span className="num min-w-0 flex-1 truncate">{e.path}</span>
                {e.class === "core" && <span className="text-2xs text-dim">core</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex min-h-0 min-w-0 flex-col">
        {error && <p className="p-3 text-xs text-warn">{error}</p>}
        {file ? (
          <>
            <div className="flex items-center gap-2 border-b border-line px-3 py-2"><span className="num min-w-0 flex-1 truncate text-xs text-ink" data-testid="repo-open-file">{file.path}</span><Badge tone={file.class === "core" ? "warn" : "plain"}>{file.class}</Badge><span className="num text-2xs text-dim">{file.totalLines} lines</span></div>
            <div ref={lineRef} className="num min-h-0 flex-1 overflow-auto py-2 text-[0.75rem] leading-5">
              {file.content.split("\n").map((line, i) => {
                const no = file.startLine + i;
                const hit = focus?.filePath === file.path && focus.line === no;
                return <div key={no} data-hit={hit || undefined} className={cx("flex", hit && "bg-[var(--adm-accent-soft)]")}><span className="w-12 shrink-0 pr-3 text-right text-dim select-none">{no}</span><code className="whitespace-pre text-soft">{line}</code></div>;
              })}
            </div>
          </>
        ) : <Empty icon={Code2} title="Pick a file" body="The agent's file opens here when it reads or edits code." />}
      </div>
    </div>
  );
}

export interface StageHandle { scroll: (slug: string, sectionId: string) => void; inspect: (slug: string) => Promise<InspectResultMessage | null> }

/** The right-hand stage: follows the agent to the exact tab, record, section or line it touches. */
export function LiveFollowStage({ focus, refresh, follow, setFollow, targeting, onTargetPicked, bind }: {
  focus: AgentFocusTarget | null; refresh: number; follow: boolean; setFollow: (on: boolean) => void;
  targeting: boolean; onTargetPicked: (picked: TargetPickedMessage) => void; bind: (handle: StageHandle) => void;
}) {
  const [tab, setTab] = useState<StageTab>("preview");
  const [strayed, setStrayed] = useState(false);
  const [slug, setSlug] = useState("home");
  const [page, setPage] = useState<PageDetail | null>(null);
  const [facts, setFacts] = useState<Record<string, FactValue>>({});
  const [theme, setTheme] = useState<ThemeTokens | null>(null);
  const [command, setCommand] = useState<PreviewCommand | null>(null);
  const inspectWaiters = useRef(new Map<string, (r: InspectResultMessage) => void>());

  useEffect(() => {
    api("GET /api/settings/facts").then((list) => setFacts(Object.fromEntries(list.map((f) => [f.key, f.value]))), () => {});
    api("GET /api/settings/theme").then((t) => setTheme(t.tokens), () => {});
  }, [refresh]);
  useEffect(() => { api("GET /api/pages/:slug", { params: { slug } }).then(setPage, () => setPage(null)); }, [slug, refresh]);

  useEffect(() => {
    if (!focus || !follow || strayed) return;
    setTab(tabFor(focus));
    if (focus.kind === "page" && focus.slug) {
      setSlug(focus.slug);
      if (focus.sectionId) setCommand({ kind: "scroll", sectionId: focus.sectionId, nonce: Date.now() });
    }
  }, [focus, follow, strayed, refresh]);

  const scroll = useCallback((target: string, sectionId: string) => { setTab("preview"); setSlug(target); setCommand({ kind: "scroll", sectionId, nonce: Date.now() }); }, []);
  const inspect = useCallback((target: string) => new Promise<InspectResultMessage | null>((resolve) => {
    setTab("preview");
    setSlug(target);
    const requestId = crypto.randomUUID();
    const timer = window.setTimeout(() => { inspectWaiters.current.delete(requestId); resolve(null); }, 5000);
    inspectWaiters.current.set(requestId, (result) => { window.clearTimeout(timer); resolve(result); });
    setCommand({ kind: "inspect", requestId, nonce: Date.now() });
  }), []);
  useEffect(() => bind({ scroll, inspect }), [bind, scroll, inspect]);

  const pick = (next: StageTab) => { setTab(next); if (follow && focus && next !== tabFor(focus)) setStrayed(true); };
  const tabs: { id: StageTab; label: string; icon: typeof Eye }[] = [{ id: "preview", label: "Live Preview", icon: Eye }, { id: "active", label: "Active Tab", icon: LayoutPanelTop }, { id: "repo", label: "Repo Explorer", icon: Code2 }];

  return (
    <section aria-label="Live follow-along stage" className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-canvas" data-testid="live-follow-stage">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <div role="tablist" aria-label="Stage" className="flex gap-1">
          {tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} data-testid={`stage-tab-${t.id}`} onClick={() => pick(t.id)}
              className={cx("chip", tab === t.id && "border-accent text-ink")}><t.icon size={13} aria-hidden />{t.label}</button>
          ))}
        </div>
        <label className="ml-auto flex items-center gap-2 text-xs text-soft"><Radar size={14} className={follow ? "text-accent" : "text-dim"} aria-hidden />Follow Agent
          <input type="checkbox" role="switch" className="switch" checked={follow} data-testid="follow-agent" onChange={(e) => { setFollow(e.target.checked); setStrayed(false); }} />
        </label>
      </div>
      <nav aria-label="Agent location" className="flex min-h-8 items-center gap-1.5 border-b border-line px-3 py-1 text-xs text-dim" data-testid="stage-breadcrumb">
        {focus ? <><span className={cx("size-1.5 rounded-full", focus.status === "reading" ? "bg-warn" : "bg-ok")} aria-hidden /><span className="capitalize">{focus.status}</span><span aria-hidden>·</span><span className="min-w-0 truncate text-soft">{focus.label}</span></> : <span>The agent has not touched anything yet.</span>}
        {targeting && <span className="ml-auto inline-flex items-center gap-1 text-accent"><Crosshair size={12} aria-hidden />Click an element in the preview</span>}
      </nav>
      {tab === "preview" && (
        page ? <PreviewPane testId="stage-preview" slug={slug} sections={page.draftSections} facts={facts} theme={theme} selectedId={focus?.kind === "page" ? focus.sectionId ?? null : null} onSelect={() => {}}
          status={<Badge tone="plain">{slug === "home" ? "/" : `/${slug}`}</Badge>} targeting={targeting} onTargetPicked={onTargetPicked} command={command}
          onInspectResult={(r) => { inspectWaiters.current.get(r.requestId)?.(r); inspectWaiters.current.delete(r.requestId); }} />
          : <div className="skeleton m-4 flex-1" aria-hidden />
      )}
      {tab === "active" && <ActiveTab focus={focus} refresh={refresh} />}
      {tab === "repo" && <RepoExplorer focus={focus} />}
      {strayed && follow && (
        <button type="button" data-testid="return-to-agent" onClick={() => { setStrayed(false); setTab(tabFor(focus)); }}
          className="btn btn-primary btn-sm absolute bottom-4 left-1/2 z-20 -translate-x-1/2 shadow-lg"><Undo2 size={14} aria-hidden />Return to Agent</button>
      )}
    </section>
  );
}
