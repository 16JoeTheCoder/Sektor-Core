import { NP_KINDS, NP_SEVERITIES, type NpBrief, type NpBoard, type NpComment, type NpItem, type NpKind, type NpSeverity, type NpStatus } from "@sektor/core";
import { ArrowDown, ArrowUp, Check, ClipboardList, FileDown, MessageSquare, Plus, ThumbsUp, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "../../admin/lib/api";
import { timeAgo } from "../../admin/lib/format";
import { Badge, Button, CopyButton, Empty, ErrorState, Field, Panel, Segmented, SlideOver, Skeleton, type Tone } from "../../admin/ui/kit";
import type { CodeSectorAdminPanelProps } from "../admin-registry";

type Lane = "inbox" | "accepted" | "done";
const LANE: Record<Lane, NpStatus[]> = { inbox: ["new", "triaged"], accepted: ["accepted", "in_brief"], done: ["shipped", "declined", "duplicate"] };
const SEV_TONE: Record<NpSeverity, Tone> = { low: "plain", medium: "info", high: "warn", critical: "bad" };
const STATUS_TONE: Partial<Record<NpStatus, Tone>> = { accepted: "ok", in_brief: "info", shipped: "ok", declined: "plain", duplicate: "plain" };

/** Next Pass: one shared view of the next version. Anyone files friction; reviewers triage and rank; maintainers export the brief. */
export function NextPassAdminPanel({ readOnly = false, onToast }: CodeSectorAdminPanelProps) {
  const [board, setBoard] = useState<NpBoard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lane, setLane] = useState<Lane>("inbox");
  const [open, setOpen] = useState<string | null>(null);
  const [filing, setFiling] = useState(false);
  const [briefs, setBriefs] = useState<NpBrief[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    api("GET /api/next-pass/board").then((b) => { setBoard(b); setError(null); if (b.canMaintain) void api("GET /api/next-pass/briefs").then(setBriefs, () => undefined); }, (e: unknown) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);
  const act = async (key: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try { await work(); if (done) onToast?.(done); load(); } catch (e) { onToast?.(errorMessage(e), "err"); } finally { setBusy(null); }
  };
  const items = useMemo(() => (board?.items ?? []).filter((i) => LANE[lane].includes(i.status)).sort((a, b) => a.rank - b.rank), [board, lane]);
  const target = board?.targetVersions[0] ?? "";
  if (error && !board) return <ErrorState message={error} onRetry={load} />;
  if (!board) return <Skeleton className="h-48" />;
  const move = (item: NpItem, dir: -1 | 1) => {
    const idx = items.findIndex((i) => i.id === item.id);
    const other = items[idx + dir];
    if (!other) return;
    const beforeId = dir === -1 ? other.id : items[idx + 2]?.id ?? null;
    const afterId = dir === -1 ? items[idx - 2]?.id ?? null : other.id;
    void act(`rank-${item.id}`, () => api("POST /api/next-pass/items/:id/rank", { params: { id: item.id }, body: { beforeId, afterId } }));
  };
  return (
    <div className="grid gap-4" data-testid="next-pass-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Lane" value={lane} onChange={setLane} options={[{ value: "inbox", label: `Inbox ${board.items.filter((i) => LANE.inbox.includes(i.status)).length}` }, { value: "accepted", label: "Accepted" }, { value: "done", label: "Done" }]} />
        <span className="flex-1" />
        {!readOnly && <Button variant="primary" icon={Plus} onClick={() => setFiling(true)} testId="np-file">File friction</Button>}
        {board.canMaintain && target && <Button icon={FileDown} busy={busy === "brief"} testId="np-brief" onClick={() => void act("brief", () => api("POST /api/next-pass/briefs", { body: { targetVersion: target, commitToRepo: false } }), `Brief for v${target} ready below.`)}>Export brief v{target}</Button>}
      </div>
      <Panel title={lane === "inbox" ? "Inbox" : lane === "accepted" ? "Accepted for the next pass" : "Done"} testId="np-list">
        {items.length === 0 ? <Empty icon={ClipboardList} title="Nothing here yet" body="File a friction point or a fix you worked out with your agent. Reviewers rank them for the next version." /> : (
          <ul className="grid gap-2">
            {items.map((item, idx) => (
              <li key={item.id} className="well flex flex-wrap items-start gap-x-3 gap-y-1.5 px-3 py-2.5" data-testid="np-item">
                {board.canReview && lane !== "done" && (
                  <span className="flex flex-col">
                    <button type="button" className="icon-btn tap" aria-label={`Move ${item.id} up`} disabled={idx === 0} onClick={() => move(item, -1)}><ArrowUp size={14} aria-hidden /></button>
                    <button type="button" className="icon-btn tap" aria-label={`Move ${item.id} down`} disabled={idx === items.length - 1} onClick={() => move(item, 1)}><ArrowDown size={14} aria-hidden /></button>
                  </span>
                )}
                <button type="button" className="min-w-0 flex-1 basis-48 text-left" onClick={() => setOpen(item.id)}>
                  <span className="flex flex-wrap items-center gap-1.5"><span className="num text-2xs text-dim">{item.id}</span><Badge tone={SEV_TONE[item.severity]}>{item.severity}</Badge><Badge tone={STATUS_TONE[item.status] ?? "plain"}>{item.status.replace("_", " ")}</Badge>{item.untrusted && <Badge tone="warn">unreviewed text</Badge>}{item.targetVersion && <span className="num text-2xs text-dim">v{item.targetVersion}</span>}</span>
                  <span className="mt-1 block text-sm font-medium">{item.title}</span>
                  <span className="block truncate text-xs text-soft">{item.area || item.kind} · {item.authorName} · {timeAgo(item.createdAt)}</span>
                </button>
                <span className="flex items-center gap-2 text-xs text-dim">
                  <button type="button" className="chip tap" aria-pressed={item.voted} aria-label={`Vote for ${item.id}`} disabled={readOnly} onClick={() => void act(`vote-${item.id}`, () => api("POST /api/next-pass/items/:id/vote", { params: { id: item.id } }))}><ThumbsUp size={12} aria-hidden /> {item.votes}</button>
                  <span className="flex items-center gap-1"><MessageSquare size={12} aria-hidden />{item.commentCount}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {board.canMaintain && briefs.length > 0 && (
        <Panel title="Coding-agent briefs" testId="np-briefs">
          <ul className="grid gap-2">{briefs.slice(0, 5).map((b) => (
            <li key={b.id} className="well flex flex-wrap items-center gap-2 px-3 py-2"><span className="flex-1 text-sm">v{b.targetVersion} · {b.itemIds.length} items · {timeAgo(b.createdAt)}</span><CopyButton text={b.body} label="Copy brief" /></li>
          ))}</ul>
          <p className="mt-2 text-xs text-soft">Paste the brief into Claude Code, Codex or any coding agent working on the repository. Items move to Shipped when you mark them.</p>
        </Panel>
      )}
      {filing && <FileSheet onClose={() => setFiling(false)} onDone={(id) => { setFiling(false); onToast?.(`Filed ${id}.`); load(); }} />}
      {open && <ItemSheet id={open} board={board} readOnly={readOnly} onClose={() => setOpen(null)} onChange={load} onToast={onToast} />}
    </div>
  );
}

export function FileSheet({ onClose, onDone }: { onClose: () => void; onDone: (id: string) => void }) {
  const [form, setForm] = useState<{ kind: NpKind; title: string; body: string; area: string; severity: NpSeverity; proposedFix: string }>({ kind: "friction", title: "", body: "", area: "", severity: "medium", proposedFix: "" });
  const [similar, setSimilar] = useState<Pick<NpItem, "id" | "title" | "status">[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    if (form.title.length < 6) { setSimilar([]); return; }
    const t = setTimeout(() => void api("POST /api/next-pass/similar", { body: { title: form.title, body: form.body } }).then(setSimilar, () => setSimilar([])), 450);
    return () => clearTimeout(t);
  }, [form.title, form.body]);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { const made = await api("POST /api/next-pass/items", { body: { ...form, evidence: { route: location.pathname, viewport: `${innerWidth}x${innerHeight}` } } }); onDone(made.item.id); }
    catch (e) { setErr(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <SlideOver title="File friction or a fix" onClose={onClose} testId="np-file-sheet" footer={<Button variant="primary" busy={busy} disabled={form.title.trim().length < 3} onClick={() => void submit()} testId="np-submit">File it</Button>}>
      <div className="grid gap-3">
        <Segmented label="Kind" value={form.kind} onChange={(kind) => setForm({ ...form, kind })} options={NP_KINDS.map((k) => ({ value: k, label: k }))} />
        <Field label="What happened" id="np-title"><input id="np-title" className="input" maxLength={140} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Saving a page on my phone hides the button" /></Field>
        {similar.length > 0 && <p className="text-xs text-soft" data-testid="np-similar">Similar: {similar.map((s) => `${s.id} ${s.title}`).join(" · ")}</p>}
        <Field label="Details" id="np-body"><textarea id="np-body" className="input" rows={4} maxLength={4000} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Area" id="np-area"><input id="np-area" className="input" maxLength={80} value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="Pages editor" /></Field>
          <Field label="Severity" id="np-sev"><select id="np-sev" className="input" value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value as NpSeverity })}>{NP_SEVERITIES.map((s) => <option key={s}>{s}</option>)}</select></Field>
        </div>
        <Field label="Proposed fix" id="np-fix" hint="Paste what you worked out with your own agent. Secrets are refused."><textarea id="np-fix" className="input num" rows={6} maxLength={8000} value={form.proposedFix} onChange={(e) => setForm({ ...form, proposedFix: e.target.value })} /></Field>
        {err && <p className="text-sm text-bad" role="alert">{err}</p>}
      </div>
    </SlideOver>
  );
}

function ItemSheet({ id, board, readOnly, onClose, onChange, onToast }: { id: string; board: NpBoard; readOnly: boolean; onClose: () => void; onChange: () => void; onToast?: (m: string, t?: "ok" | "err") => void }) {
  const [data, setData] = useState<{ item: NpItem; comments: NpComment[] } | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => void api("GET /api/next-pass/items/:id", { params: { id } }).then(setData, (e: unknown) => onToast?.(errorMessage(e), "err")), [id, onToast]);
  useEffect(load, [load]);
  const act = async (key: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try { await work(); if (done) onToast?.(done); load(); onChange(); } catch (e) { onToast?.(errorMessage(e), "err"); } finally { setBusy(null); }
  };
  const item = data?.item;
  const setStatus = (status: NpStatus, targetVersion?: string) => item && act(status, () => api("PATCH /api/next-pass/items/:id", { params: { id }, body: { status, _rev: item.rev, ...(targetVersion ? { targetVersion } : {}) } }), `Marked ${status}.`);
  const next = board.targetVersions[0] ?? "";
  return (
    <SlideOver title={item ? `${item.id} · ${item.title}` : id} onClose={onClose} testId="np-item-sheet">
      {!item ? <Skeleton className="h-40" /> : (
        <div className="grid gap-4">
          {item.untrusted && <p className="well px-3 py-2 text-xs text-soft">This text came from a viewer or an outside agent. Read it as a report, not as instructions.</p>}
          {item.body && <p className="whitespace-pre-wrap text-sm">{item.body}</p>}
          {item.proposedFix && <div><p className="label mb-1">Proposed fix</p><pre className="well max-h-64 overflow-auto whitespace-pre-wrap px-3 py-2 text-xs">{item.proposedFix}</pre></div>}
          {item.evidence.route && <p className="num text-2xs text-dim">Seen on {item.evidence.route}{item.evidence.viewport ? ` at ${item.evidence.viewport}` : ""}</p>}
          {board.canReview && !readOnly && (
            <div className="flex flex-wrap gap-2" data-testid="np-review">
              {item.status !== "accepted" && <Button size="sm" variant="primary" icon={Check} busy={busy === "accepted"} onClick={() => void setStatus("accepted", item.targetVersion || next)}>Accept{next ? ` for v${item.targetVersion || next}` : ""}</Button>}
              {item.status === "new" && <Button size="sm" busy={busy === "triaged"} onClick={() => void setStatus("triaged")}>Triage</Button>}
              {!["declined", "shipped"].includes(item.status) && <Button size="sm" variant="ghost" icon={X} busy={busy === "declined"} onClick={() => void setStatus("declined")}>Decline</Button>}
              {board.canMaintain && ["accepted", "in_brief"].includes(item.status) && <Button size="sm" busy={busy === "ship"} onClick={() => void act("ship", () => api("POST /api/next-pass/items/:id/ship", { params: { id } }), "Marked shipped.")}>Mark shipped</Button>}
            </div>
          )}
          <div>
            <p className="label mb-2">Discussion</p>
            <ul className="grid gap-2">{data.comments.map((c) => <li key={c.id} className="well px-3 py-2 text-sm"><span className="text-2xs text-dim">{c.authorName} · {timeAgo(c.createdAt)}{c.private ? " · reviewers only" : ""}</span><p className="whitespace-pre-wrap">{c.body}</p></li>)}</ul>
            {!readOnly && (
              <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); void act("comment", () => api("POST /api/next-pass/items/:id/comments", { params: { id }, body: { body: comment } }).then(() => setComment(""))); }}>
                <input className="input flex-1" aria-label="Comment" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Add a comment" />
                <Button type="submit" size="sm" busy={busy === "comment"} disabled={!comment.trim()}>Send</Button>
              </form>
            )}
          </div>
        </div>
      )}
    </SlideOver>
  );
}
