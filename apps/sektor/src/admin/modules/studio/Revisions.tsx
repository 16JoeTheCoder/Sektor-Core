import { diffSections, type FieldChange, type PageRevision, type SectionInstance, type SectionSchema } from "@sektor/core";
import { History, RotateCcw, Rocket, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { formatDateTime, plural, preview, timeAgo } from "../../lib/format";
import { useApi } from "../../lib/use-api";
import { Badge, Button, cx, ErrorState, IconButton, Range, Ring, Skeleton } from "../../ui/kit";

const KIND: Record<PageRevision["kind"], string> = { seed: "First version", save: "Saved", publish: "Published", restore: "Restored", agent: "Agent edit", merge: "Branch merged" };
const MARK = { added: "+", removed: "−", changed: "~" } as const;

export function ChangeChips({ changes, limit = 12 }: { changes: FieldChange[]; limit?: number }) {
  const [open, setOpen] = useState<string | null>(null);
  const active = changes.find((change) => change.path === open);
  if (changes.length === 0) return <p className="text-xs text-dim">No field changes.</p>;
  return (
    <div className="grid gap-2">
      <ul className="flex flex-wrap gap-1.5">
        {changes.slice(0, limit).map((change) => (
          <li key={`${change.path}-${change.kind}`}><button type="button" className="chip" aria-pressed={open === change.path} onClick={() => setOpen(open === change.path ? null : change.path)}><span className={cx("num font-semibold", change.kind === "added" ? "text-ok" : change.kind === "removed" ? "text-warn" : "text-sky")} aria-hidden>{MARK[change.kind]}</span>{change.label}<span className="sr-only"> {change.kind}</span></button></li>
        ))}
        {changes.length > limit && <li className="chip border-transparent!">{changes.length - limit} more</li>}
      </ul>
      {active && (
        <dl className="well grid gap-x-5 gap-y-2 p-3 text-xs sm:grid-cols-2">
          <div className="min-w-0"><dt className="text-dim">Before</dt><dd className="mt-0.5 break-words text-soft">{preview(active.before, 400)}</dd></div>
          <div className="min-w-0"><dt className="text-dim">After</dt><dd className="mt-0.5 break-words">{preview(active.after, 400)}</dd></div>
        </dl>
      )}
    </div>
  );
}

interface Props {
  slug: string; version: number; draft: SectionInstance[]; schemas: SectionSchema[]; busy: boolean; canEdit: boolean;
  onShow: (revision: PageRevision | null) => void; onRestore: (revision: PageRevision, publish: boolean) => void; onClose: () => void;
}
/** Docked under the preview so scrubbing shows each version on the real page. */
export function Revisions({ slug, version, draft, schemas, busy, canEdit, onShow, onRestore, onClose }: Props) {
  const revisions = useApi("GET /api/pages/:slug/revisions", { params: { slug } });
  const { reload } = revisions;
  const [position, setPosition] = useState<number | null>(null);
  const timeline = useMemo(() => [...(revisions.data ?? [])].reverse(), [revisions.data]);
  const at = Math.min(position ?? timeline.length - 1, timeline.length - 1);
  const current = timeline[at];

  useEffect(() => { setPosition(null); void reload(); }, [version, reload]);
  useEffect(() => { onShow(position === null ? null : (current ?? null)); }, [position, current, onShow]);
  useEffect(() => () => onShow(null), [onShow]);
  const restoreChanges = useMemo(() => (current ? diffSections(draft, current.sections, schemas) : []), [current, draft, schemas]);

  return (
    <section aria-label="Revisions" className="anim-rise max-h-[55%] shrink-0 overflow-y-auto border-t border-edge bg-card p-4">
      <div className="mb-3 flex items-center gap-2"><History size={16} className="text-dim" aria-hidden /><h2 className="font-display text-base font-semibold tracking-tight">Revisions</h2>{timeline.length > 0 && <span className="num text-xs text-dim">{at + 1} of {timeline.length}</span>}<IconButton label="Close revisions" icon={X} className="ml-auto" onClick={onClose} /></div>
      {revisions.error && !revisions.data ? <ErrorState message={revisions.error.message} onRetry={() => void reload()} /> : !revisions.data ? <Skeleton className="h-28" /> : !current ? <p className="text-soft">No revisions yet. Save the page to record one.</p> : (
        <div className="grid gap-4">
          <div>
            <Range testId="revision-scrubber" label="Revision" min={0} max={Math.max(0, timeline.length - 1)} value={at} onChange={setPosition} />
            <div className="mt-1 flex justify-between px-1" aria-hidden>{timeline.map((item, i) => <span key={`${item.rev}-${item.createdAt}`} className={cx("h-2 rounded-full", item.kind === "publish" ? "w-1 bg-ok" : item.kind === "agent" ? "w-1 bg-sky" : "w-0.5 bg-edge", i === at && "w-1! bg-ink!")} />)}</div>
          </div>
          <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
            <Ring value={current.launchScore} label={`Launch score ${current.launchScore} of 100`} />
            <div className="min-w-0 flex-1"><p className="flex flex-wrap items-center gap-2 font-medium">{KIND[current.kind]}<Badge tone={current.kind === "publish" ? "ok" : current.kind === "agent" ? "info" : "plain"}><span className="num">rev {current.rev}</span></Badge></p><p className="text-xs text-soft" title={formatDateTime(current.createdAt)}>{current.author}, {timeAgo(current.createdAt).toLowerCase()}</p></div>
            <div className="flex flex-wrap gap-2"><Button size="sm" icon={RotateCcw} busy={busy} disabled={!canEdit} onClick={() => onRestore(current, false)}>Restore to draft</Button><Button size="sm" variant="primary" icon={Rocket} busy={busy} disabled={!canEdit} onClick={() => onRestore(current, true)}>Restore and publish</Button></div>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div><p className="mb-2 text-xs font-medium text-soft">Changed in this revision</p><ChangeChips key={current.rev} changes={current.changes} /></div>
            <div><p className="mb-2 text-xs font-medium text-soft">{restoreChanges.length === 0 ? "Same as your draft" : `Restoring changes ${plural(restoreChanges.length, "field")} in your draft`}</p>{restoreChanges.length > 0 && <ChangeChips key={`d${current.rev}`} changes={restoreChanges} />}</div>
          </div>
        </div>
      )}
    </section>
  );
}
