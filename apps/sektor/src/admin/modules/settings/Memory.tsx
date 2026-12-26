import { MEMORY_KINDS, type MemoryKind, type MemoryNote } from "@sektor/core";
import { Brain, Check, Database, Pin, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { confirmDialog, toast } from "../../lib/dialog";
import { timeAgo } from "../../lib/format";
import { useApi } from "../../lib/use-api";
import { Badge, Button, Empty, ErrorState, Field, IconButton, Panel, Skeleton } from "../../ui/kit";

const SCOPES = [{ value: "user", label: "Only me" }, { value: "org", label: "Everyone" }, { value: "role:editor", label: "Editors and owners" }, { value: "role:owner", label: "Owners" }] as const;
const scopeLabel = (scope: string) => (scope.startsWith("user:") ? "Only you" : scope === "org" ? "Everyone" : scope === "role:owner" ? "Owners" : scope === "role:editor" ? "Editors and owners" : scope === "role:viewer" ? "Everyone signed in" : scope);

/** Settings → Memory: what Sektor remembers for you and for the organisation, plus the knowledge index. */
export default function Memory() {
  const { isOwner } = useAdmin();
  const memory = useApi("GET /api/memory");
  const kb = useApi("GET /api/kb/status");
  const [form, setForm] = useState<{ scope: (typeof SCOPES)[number]["value"]; kind: MemoryKind; title: string; body: string }>({ scope: "user", kind: "fact", title: "", body: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (key: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try { await work(); if (done) toast(done); await Promise.all([memory.reload(), kb.reload()]); } catch (error) { toast(errorMessage(error), "warn"); } finally { setBusy(null); }
  };
  if (!memory.data) return memory.error ? <ErrorState message={memory.error.message} onRetry={() => void memory.reload()} /> : <Skeleton className="h-64" />;
  const { notes, proposals, canCurate } = memory.data;
  const mine = notes.filter((n) => n.scope.startsWith("user:"));
  const shared = notes.filter((n) => !n.scope.startsWith("user:"));
  const row = (note: MemoryNote) => (
    <li key={note.id} className="flex flex-wrap items-start gap-3 p-3" data-testid="memory-note">
      <div className="min-w-0 flex-1 basis-56">
        <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">{note.pinned && <Pin size={12} className="text-accent" aria-label="Pinned" />}{note.title}<Badge tone="plain">{note.kind}</Badge>{note.source === "inferred" && <Badge tone="warn">inferred</Badge>}</p>
        <p className="mt-0.5 text-[0.8125rem] text-soft">{note.body}</p>
        <p className="mt-1 text-2xs text-dim">{scopeLabel(note.scope)} · {note.authorKind === "agent" ? "by the agent" : note.authorKind === "token" ? "by an outside AI" : "by a person"} · {timeAgo(note.updatedAt)}</p>
      </div>
      <div className="-mr-2 flex">
        {note.status === "proposed" && (canCurate || note.scope.startsWith("user:")) && <IconButton label={`Approve ${note.title}`} icon={Check} onClick={() => void act(`ok-${note.id}`, () => api("POST /api/memory/:id/approve", { params: { id: note.id } }), "Approved.")} />}
        <IconButton label={`Forget ${note.title}`} icon={Trash2} onClick={() => void (async () => {
          if (!(await confirmDialog({ title: `Forget "${note.title}"?`, body: "Sektor deletes the note and its search copy. A backup restore will not bring it back.", confirmLabel: "Forget", tone: "danger" }))) return;
          await act(`del-${note.id}`, () => api("DELETE /api/memory/:id", { params: { id: note.id } }), "Forgotten.");
        })()} />
      </div>
    </li>
  );
  const indexed = kb.data ? Object.values(kb.data.chunks).reduce((a, b) => a + (b ?? 0), 0) : 0;
  return (
    <div className="grid gap-4" data-testid="memory-settings">
      <Panel title="What Sektor remembers about you" note={<span className="text-xs text-dim">Only you and your agent see these.</span>}>
        {mine.length === 0 ? <Empty icon={Brain} title="Nothing yet" body="Tell the agent to remember something, or add a note below." /> : <ul className="divide-y divide-line">{mine.map(row)}</ul>}
      </Panel>
      <Panel title="Shared with the team">
        {shared.length === 0 ? <p className="text-sm text-soft">No shared notes yet. Decisions you save from MCP agents appear here too.</p> : <ul className="divide-y divide-line">{shared.map(row)}</ul>}
      </Panel>
      {proposals.length > 0 && (
        <Panel title="Waiting for approval" note={<Badge tone="warn">{proposals.length}</Badge>} testId="memory-proposals">
          <p className="mb-2 text-xs text-soft">The agent and outside AIs suggest notes here. Nothing is used until a person approves it.</p>
          <ul className="divide-y divide-line">{proposals.map(row)}</ul>
        </Panel>
      )}
      <Panel title="Add a note">
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void act("add", () => api("POST /api/memory", { body: form }).then(() => setForm({ ...form, title: "", body: "" })), "Saved."); }}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Who sees it" id="mem-scope"><select id="mem-scope" className="input" value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value as typeof form.scope })}>{SCOPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</select></Field>
            <Field label="Kind" id="mem-kind"><select id="mem-kind" className="input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as MemoryKind })}>{MEMORY_KINDS.map((k) => <option key={k}>{k}</option>)}</select></Field>
            <Field label="Title" id="mem-title"><input id="mem-title" className="input" maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
          </div>
          <Field label="Note" id="mem-body" hint={`${form.body.length}/600. Never paste passwords or keys; Sektor refuses them.`}><textarea id="mem-body" className="input" rows={3} maxLength={600} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} /></Field>
          <Button type="submit" variant="primary" busy={busy === "add"} disabled={!form.title.trim() || !form.body.trim()} className="justify-self-start">Save note</Button>
        </form>
      </Panel>
      {kb.data && (
        <Panel title="Knowledge index" testId="kb-status" note={<Badge tone={kb.data.mode === "hybrid" ? "ok" : "plain"} icon={Database}>{kb.data.mode === "hybrid" ? "Keyword + meaning" : "Keyword"}</Badge>}>
          <p className="text-sm text-soft">{indexed} passages from pages, posts, plugins, memory, Next Pass and the docs. {kb.data.queued > 0 ? `${kb.data.queued} waiting to index.` : "Up to date."}{kb.data.lastRunAt ? ` Last run ${timeAgo(kb.data.lastRunAt).toLowerCase()}.` : ""}</p>
          {isOwner && (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" icon={RefreshCw} busy={busy === "rebuild"} onClick={() => void act("rebuild", () => api("POST /api/kb/rebuild"), "Rebuild queued.")}>Rebuild index</Button>
              <Button size="sm" busy={busy === "vectors"} disabled={!kb.data.vectorsBound && kb.data.mode === "keyword"} onClick={() => void act("vectors", () => api("PUT /api/kb/settings", { body: { vectors: kb.data?.mode !== "hybrid" } }))}>{kb.data.mode === "hybrid" ? "Turn off meaning search" : "Turn on meaning search"}</Button>
            </div>
          )}
          {isOwner && !kb.data.vectorsBound && <p className="mt-2 text-xs text-dim">Meaning search needs the AI and VECTORS bindings. SETUP.md, "Knowledge index", shows the two lines to add to wrangler.jsonc.</p>}
          {kb.data.mode === "hybrid" && <p className="mt-2 text-xs text-dim">Today {kb.data.neuronsToday} of 8,000 neurons; this month {Math.round(kb.data.queriedDimsMonth / 1e6)}M of 30M queried dimensions.</p>}
        </Panel>
      )}
    </div>
  );
}
