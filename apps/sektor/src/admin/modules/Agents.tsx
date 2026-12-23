import { Suspense, lazy } from "react";
import { navigate, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { SampleBadge, SERIES, Sparkline } from "../ui/charts";
import { Badge, ErrorState, PageHeader, Skeleton, cx } from "../ui/kit";
import { TabBar } from "../ui/tabs";
import type { AgentsOverview } from "@sektor/core";

const Playground = lazy(() => import("./agents/Playground"));
const Recorder = lazy(() => import("./agents/Recorder"));
const Connect = lazy(() => import("./agents/Connect"));
const Branches = lazy(() => import("./agents/Branches"));
const Sentinel = lazy(() => import("./agents/Sentinel"));
const TABS = [{ id: "playground", label: "Playground" }, { id: "recorder", label: "Flight recorder" }, { id: "connect", label: "Connect" }, { id: "branches", label: "Branches" }, { id: "sentinel", label: "Noise filter" }] as const;

function Telemetry({ data }: { data: AgentsOverview }) {
  const share = Math.min(100, (data.briefTokens / data.briefBudget) * 100);
  const within = data.briefTokens <= data.briefBudget;
  const latency = data.latencySpark.at(-1) ?? 0;
  const calls = data.tools.reduce((sum, tool) => sum + tool.calls14d, 0);
  return (
    <section aria-label="Agent telemetry" className="card mb-6 grid divide-line max-sm:divide-y sm:grid-cols-2 xl:grid-cols-[1.15fr_1.5fr_1fr_.6fr] xl:divide-x">
      <div className="p-5"><p className="text-[0.8125rem] font-medium text-soft">Site brief</p><p className="num mt-1.5 text-2xl font-semibold tracking-[-0.04em]">{data.briefTokens}<span className="text-sm font-normal text-soft"> / {data.briefBudget} tok</span></p>
        <div className="relative mt-3 h-2 rounded-full bg-raised" role="meter" aria-label="Brief tokens used" aria-valuenow={data.briefTokens} aria-valuemin={0} aria-valuemax={data.briefBudget}><div className={cx("h-full rounded-full", within ? "bg-ok" : "bg-warn")} style={{ width: `${share}%` }} /></div>
        <p className="mt-2 text-xs text-dim">{within ? `${data.briefBudget - data.briefTokens} tokens to spare` : "Over budget"}</p></div>
      <div className="p-5"><p className="flex items-center justify-between text-[0.8125rem] font-medium text-soft">Tools<Badge tone={data.tools.length === 5 ? "ok" : "warn"}><span className="num">{data.tools.length}/5 ready</span></Badge></p><ul className="mt-3 flex flex-wrap gap-1.5">{data.tools.map((tool) => <li key={tool.name} className="chip num" title={tool.description}>{tool.name}<span className="text-dim">{tool.calls14d}</span></li>)}</ul><p className="mt-2 text-xs text-dim"><span className="num">{calls}</span> calls in 14 days</p></div>
      <div className="p-5"><p className="flex items-center justify-between gap-2 text-[0.8125rem] font-medium text-soft">Tool latency{data.sampleData && <SampleBadge />}</p><p className="num mt-1.5 text-2xl font-semibold tracking-[-0.04em]">{Math.round(latency)}<span className="text-sm font-normal text-soft"> ms</span></p><div className="mt-1"><Sparkline values={data.latencySpark} label="Tool latency trend" height={40} color={SERIES[1]} /></div></div>
      <div className="p-5"><p className="text-[0.8125rem] font-medium text-soft">Open branches</p><p className="num mt-1.5 text-2xl font-semibold tracking-[-0.04em]">{data.activeBranches}</p></div>
    </section>
  );
}

export default function Agents() {
  const { segments } = useRoute();
  const overview = useApi("GET /api/agents/overview");
  const tab = TABS.find((item) => item.id === segments[1])?.id ?? "playground";
  const data = overview.data;
  return (
    <>
      <PageHeader title="Agents" />
      {data ? <Telemetry data={data} /> : overview.error ? <div className="mb-6"><ErrorState message={overview.error.message} onRetry={() => void overview.reload()} /></div> : <Skeleton className="mb-6 h-36" />}
      <TabBar label="Agent tools" tabs={TABS} value={tab} onChange={(id) => void navigate(id === "playground" ? "/admin/agents" : `/admin/agents/${id}`)} />
      <div role="tabpanel" aria-labelledby={`tab-${tab}`}>
        <Suspense fallback={<Skeleton className="h-96" />}>
          {tab === "playground" && <div className="grid gap-4"><Playground onRun={() => void overview.reload()} /><Recorder overview={data} compact /></div>}
          {tab === "recorder" && <Recorder overview={data} />}
          {tab === "connect" && <Connect mcpUrl={data?.mcpUrl ?? `${location.origin}/mcp`} />}
          {tab === "branches" && <Branches onChange={() => void overview.reload()} />}
          {tab === "sentinel" && <Sentinel />}
        </Suspense>
      </div>
    </>
  );
}
