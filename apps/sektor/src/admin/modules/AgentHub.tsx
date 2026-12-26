import type { AgentsOverview } from "@sektor/core";
import { Suspense, lazy, useEffect } from "react";
import { useAdmin } from "../lib/context";
import { navigate, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { OperatorWorkspace } from "../operator/OperatorWorkspace";
import { SampleBadge, SERIES, Sparkline } from "../ui/charts";
import { Badge, ErrorState, Skeleton, cx } from "../ui/kit";
import { TabBar } from "../ui/tabs";

const Playground = lazy(() => import("./agents/Playground"));
const Recorder = lazy(() => import("./agents/Recorder"));
const Connect = lazy(() => import("./agents/Connect"));
const Branches = lazy(() => import("./agents/Branches"));
const Sentinel = lazy(() => import("./agents/Sentinel"));

/** One Agent entry: Chat (/admin/agent), MCP & API Keys (/admin/agent/mcp), Flight Recorder & Branches (/admin/agent/history). */
const TABS = [{ id: "chat", label: "Chat" }, { id: "mcp", label: "MCP & API Keys" }, { id: "history", label: "Flight Recorder & Branches" }] as const;
const HISTORY_TABS = [{ id: "recorder", label: "Snapshot timeline" }, { id: "branches", label: "Branches" }, { id: "sentinel", label: "Noise filter" }] as const;
const tabHref = (id: string) => (id === "chat" ? "/admin/agent" : `/admin/agent/${id}`);

function Telemetry({ data }: { data: AgentsOverview }) {
  const share = Math.min(100, (data.briefTokens / data.briefBudget) * 100);
  const within = data.briefTokens <= data.briefBudget;
  const latency = data.latencySpark.at(-1) ?? 0;
  const calls = data.tools.reduce((sum, tool) => sum + tool.calls14d, 0);
  return (
    <section aria-label="Agent telemetry" className="card mb-6 grid divide-line max-sm:divide-y sm:grid-cols-2 xl:grid-cols-[1.15fr_1.5fr_1fr_.6fr] xl:divide-x">
      <div className="p-5"><p className="text-[0.8125rem] font-medium text-soft">L0 site brief</p><p className="num mt-1.5 text-2xl font-semibold tracking-[-0.04em]">{data.briefTokens}<span className="text-sm font-normal text-soft"> / {data.briefBudget} tok</span></p>
        <div className="relative mt-3 h-2 rounded-full bg-raised" role="meter" aria-label="Brief tokens used" aria-valuenow={data.briefTokens} aria-valuemin={0} aria-valuemax={data.briefBudget}><div className={cx("h-full rounded-full", within ? "bg-ok" : "bg-warn")} style={{ width: `${share}%` }} /></div>
        <p className="mt-2 text-xs text-dim">{within ? `${data.briefBudget - data.briefTokens} tokens to spare` : "Over budget"}</p></div>
      <div className="p-5"><p className="flex items-center justify-between text-[0.8125rem] font-medium text-soft">/mcp tools<Badge tone={data.tools.length === 5 ? "ok" : "warn"}><span className="num">{data.tools.length}/5 ready</span></Badge></p><ul className="mt-3 flex flex-wrap gap-1.5">{data.tools.map((tool) => <li key={tool.name} className="chip num" title={tool.description}>{tool.name}<span className="text-dim">{tool.calls14d}</span></li>)}</ul><p className="mt-2 text-xs text-dim"><span className="num">{calls}</span> calls in 14 days</p></div>
      <div className="p-5"><p className="flex items-center justify-between gap-2 text-[0.8125rem] font-medium text-soft">Tool latency{data.sampleData && <SampleBadge />}</p><p className="num mt-1.5 text-2xl font-semibold tracking-[-0.04em]">{Math.round(latency)}<span className="text-sm font-normal text-soft"> ms</span></p><div className="mt-1"><Sparkline values={data.latencySpark} label="Tool latency trend" height={40} color={SERIES[1]} /></div></div>
      <div className="p-5"><p className="text-[0.8125rem] font-medium text-soft">Open branches</p><p className="num mt-1.5 text-2xl font-semibold tracking-[-0.04em]">{data.activeBranches}</p></div>
    </section>
  );
}

function Tools({ tab }: { tab: "mcp" | "history" }) {
  const { segments } = useRoute();
  const overview = useApi("GET /api/agents/overview");
  const data = overview.data;
  const sub = HISTORY_TABS.find((item) => item.id === segments[2])?.id ?? "recorder";
  return (
    <div className="mx-auto w-full max-w-[90rem] px-4 pb-10 sm:px-6">
      {tab === "mcp" && (data ? <Telemetry data={data} /> : overview.error ? <div className="mb-6"><ErrorState message={overview.error.message} onRetry={() => void overview.reload()} /></div> : <Skeleton className="mb-6 h-36" />)}
      {tab === "history" && <TabBar label="History views" tabs={HISTORY_TABS} value={sub} onChange={(id) => void navigate(id === "recorder" ? "/admin/agent/history" : `/admin/agent/history/${id}`)} />}
      <Suspense fallback={<Skeleton className="h-96" />}>
        {tab === "mcp" && <div className="grid gap-4"><Playground onRun={() => void overview.reload()} /><Connect mcpUrl={data?.mcpUrl ?? `${location.origin}/mcp`} /></div>}
        {tab === "history" && sub === "recorder" && <Recorder overview={data} />}
        {tab === "history" && sub === "branches" && <Branches onChange={() => void overview.reload()} />}
        {tab === "history" && sub === "sentinel" && <Sentinel />}
      </Suspense>
    </div>
  );
}

export default function AgentHub() {
  const { segments } = useRoute();
  const { setFocusMode } = useAdmin();
  const tab = TABS.find((item) => item.id === segments[1])?.id ?? "chat";
  // Chat fills the viewport like the old full-screen Operator; the other tabs scroll like any admin page.
  useEffect(() => { setFocusMode(tab === "chat"); return () => setFocusMode(false); }, [setFocusMode, tab]);
  return (
    <div className={cx("flex flex-col", tab === "chat" && "h-[calc(100dvh-3.5rem)]")}>
      <div className="shrink-0 px-4 pt-3 sm:px-6 [&>[role=tablist]]:mb-0 [&>[role=tablist]]:flex-nowrap [&>[role=tablist]]:overflow-x-auto [&>[role=tablist]]:[scrollbar-width:none]">
        <TabBar label="Agent" tabs={TABS} value={tab} onChange={(id) => void navigate(tabHref(id))} />
      </div>
      <div role="tabpanel" aria-labelledby={`tab-${tab}`} className={cx(tab === "chat" ? "min-h-0 flex-1" : "pt-6")}>
        {tab === "chat" ? <OperatorWorkspace /> : <Tools tab={tab} />}
      </div>
    </div>
  );
}

/** Legacy /admin/operator and /admin/agents/* addresses land on the matching Agent tab. */
export function LegacyAgentRedirect() {
  const { segments, query } = useRoute();
  useEffect(() => {
    const [first, second] = segments;
    const target = first === "operator" ? "/admin/agent"
      : second === "recorder" ? "/admin/agent/history"
        : second === "branches" || second === "sentinel" ? `/admin/agent/history/${second}`
          : "/admin/agent/mcp";
    const q = query.toString();
    void navigate(q ? `${target}?${q}` : target, { replace: true });
  }, [segments, query]);
  return <Skeleton className="m-6 h-96" />;
}
