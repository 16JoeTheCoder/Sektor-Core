import type { AgentsOverview, JsonPatchOp, SnapshotRecord } from "@sektor/core";
import { ChevronRight, RadioTower, RotateCcw } from "lucide-react";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { confirmDialog, toast } from "../../lib/dialog";
import { formatCompact, formatDateTime, formatDay, formatNumber, plural, timeAgo } from "../../lib/format";
import { Link } from "../../lib/router";
import { useApi } from "../../lib/use-api";
import { AXIS, ChartBox, ChartTip, GRID, SampleBadge, SERIES } from "../../ui/charts";
import { Badge, Button, cx, Empty, ErrorState, Panel, Skeleton } from "../../ui/kit";
import { ChangeChips } from "../studio/Revisions";

const OP_TONE: Record<JsonPatchOp["op"], string> = { add: "text-[#5ee0b0]", replace: "text-[#8fc2ff]", remove: "text-[#fbc565]", move: "text-[#c4b0ff]", copy: "text-[#c4b0ff]", test: "text-dim" };
function Ops({ ops, label }: { ops: JsonPatchOp[]; label: string }) {
  return (
    <div className="min-w-0"><p className="mb-1.5 text-xs font-medium text-soft">{label}</p>
      <ol tabIndex={0} aria-label={label} className="well num grid max-h-64 gap-1 overflow-auto p-3 text-xs leading-5">{ops.map((op, i) => <li key={i} className="break-words"><span className={cx("mr-2 font-semibold", OP_TONE[op.op])}>{op.op}</span><span className="text-soft">{op.path || "/"}</span>{"from" in op && <span className="text-dim"> from {op.from}</span>}{"value" in op && <span className="block pl-4 text-ink">{JSON.stringify(op.value)?.slice(0, 400)}</span>}</li>)}</ol></div>
  );
}

function Step({ snapshot, onRolledBack }: { snapshot: SnapshotRecord; onRolledBack: (next: SnapshotRecord) => void }) {
  const { canEdit } = useAdmin();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const delta = snapshot.scoreBefore !== null && snapshot.scoreAfter !== null ? snapshot.scoreAfter - snapshot.scoreBefore : null;
  const undone = snapshot.rolledBackAt !== null;
  const rollback = async () => {
    if (!(await confirmDialog({ title: "Roll back this edit?", body: `${snapshot.target} returns to how it was before "${snapshot.label}".`, confirmLabel: "Roll back", tone: "primary" }))) return;
    setBusy(true);
    try { onRolledBack(await api("POST /api/agents/rollback/:id", { params: { id: snapshot.id } })); toast("Rolled back."); } catch (error) { toast(errorMessage(error), "warn"); } finally { setBusy(false); }
  };
  return (
    <li className="relative pl-7 before:absolute before:top-9 before:-bottom-1 before:left-[7px] before:w-px before:bg-line last:before:hidden">
      <span className={cx("absolute top-5 left-0 size-[15px] rounded-full border-[3px] border-card", undone ? "bg-dim" : "bg-blue")} aria-hidden />
      <div className={cx("well", open && "border-edge!")}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 p-2 pr-3">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-h-10 min-w-0 flex-1 basis-60 items-center gap-2 rounded-md px-1.5 text-left"><ChevronRight size={16} className={cx("shrink-0 text-dim transition-transform", open && "rotate-90")} aria-hidden /><span className="min-w-0"><span className={cx("block truncate text-[0.8125rem] font-medium", undone && "text-dim line-through")}>{snapshot.label || "Edit"}</span><span className="block truncate text-xs text-dim"><span className="num">{snapshot.target}</span>, {snapshot.author}, <span title={formatDateTime(snapshot.createdAt)}>{timeAgo(snapshot.createdAt).toLowerCase()}</span></span></span></button>
          <span className="num text-xs text-soft">{plural(snapshot.ops.length, "op")}</span>
          {delta !== null && delta !== 0 && <Badge tone={delta > 0 ? "ok" : delta < 0 ? "warn" : "plain"}><span className="num">score {delta > 0 ? "+" : ""}{delta}</span></Badge>}
          <span className="num text-xs text-soft">{formatNumber(snapshot.tokensSaved)} tok saved</span>
          {undone ? <Badge>Rolled back</Badge> : <Button size="sm" icon={RotateCcw} busy={busy} disabled={!canEdit} onClick={() => void rollback()}>Roll back</Button>}
        </div>
        {open && <div className="grid gap-4 border-t border-line p-4"><ChangeChips changes={snapshot.changes} /><div className="grid gap-4 md:grid-cols-2"><Ops label="Patch applied" ops={snapshot.ops} /><Ops label="Patch to undo it" ops={snapshot.reverseOps} /></div></div>}
      </div>
    </li>
  );
}

export default function Recorder({ overview, compact = false }: { overview: AgentsOverview | undefined; compact?: boolean }) {
  const snapshots = useApi("GET /api/agents/snapshots");
  const { reloadStatus } = useAdmin();
  const list = snapshots.data ?? [];
  const shown = compact ? list.slice(0, 5) : list;
  const total = overview?.commits.reduce((sum, day) => sum + day.commits, 0) ?? 0;
  const saved = overview?.commits.reduce((sum, day) => sum + day.tokensSaved, 0) ?? 0;
  return (
    <Panel title="Flight recorder" note={overview?.sampleData && <SampleBadge />} action={<p className="num text-xs text-soft"><span className="text-sm font-semibold text-ink">{total}</span> commits, <span className="text-sm font-semibold text-ink">{formatCompact(saved)}</span> tokens saved</p>}>
      <div data-testid="chart-commits" className="mb-5">
        {overview ? <ChartBox height={150} label={`Commits per day, ${total} in total`}><BarChart data={overview.commits} margin={{ top: 4, right: 4, bottom: 0, left: -24 }}><CartesianGrid {...GRID} /><XAxis dataKey="day" {...AXIS} tickFormatter={formatDay} minTickGap={24} height={22} /><YAxis {...AXIS} width={52} allowDecimals={false} tickCount={4} /><Tooltip cursor={{ fill: "#15203a", opacity: 0.6 }} content={<ChartTip title={formatDay} format={(value) => plural(value, "commit")} />} /><Bar name="Commits" dataKey="commits" fill={SERIES[0]} radius={[4, 4, 0, 0]} maxBarSize={26} isAnimationActive={false} /></BarChart></ChartBox> : <Skeleton className="h-[150px]" />}
      </div>
      {snapshots.error && !snapshots.data ? <ErrorState message={snapshots.error.message} onRetry={() => void snapshots.reload()} /> : !snapshots.data ? <Skeleton className="h-40" /> : list.length === 0 ? <Empty icon={RadioTower} title="No agent edits yet" body="Each edit an agent makes is recorded here with the steps to undo it." /> : (
        <><ol className="grid gap-2">{shown.map((snapshot) => <Step key={snapshot.id} snapshot={snapshot} onRolledBack={() => { void snapshots.reload(); reloadStatus(); }} />)}</ol>
          {compact && list.length > shown.length && <Link href="/admin/agents/recorder" className="btn btn-plain mt-4 self-start">Show all {list.length} edits</Link>}</>
      )}
    </Panel>
  );
}
