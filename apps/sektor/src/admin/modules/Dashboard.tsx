import type { DashboardOverview, Kpi, ReleaseEntry, RepairPacket, VersionsStatus } from "@sektor/core";
import {
  ArrowDownRight,
  ArrowUpCircle,
  ArrowUpRight,
  Bot,
  FilePlus2,
  HardDrive,
  Minus,
  PenLine,
  ShieldCheck,
  Sparkles,
  Store,
  TriangleAlert,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, Pie, PieChart, Tooltip, XAxis, YAxis } from "recharts";
import { describeActivity } from "../lib/activity";
import { api, errorMessage } from "../lib/api";
import { useAdmin } from "../lib/context";
import { toast } from "../lib/dialog";
import { formatBytes, formatCompact, formatDate, formatDay, formatNumber, plural, timeAgo } from "../lib/format";
import { useMediaQuery } from "../lib/media-query";
import { Link } from "../lib/router";
import { useApi } from "../lib/use-api";
import { ChartBox, ChartTip, Legend, SampleBadge, Sparkline, useChartTheme } from "../ui/charts";
import { Badge, Button, cx, Empty, ErrorState, Modal, PageHeader, Panel, Segmented, Skeleton } from "../ui/kit";
import { UpgradeDrawer } from "../versions/UpgradeDrawer";

/** 270 degree arc, gap at the bottom. */
function arc(radius: number) {
  const point = (angle: number) => `${130 + radius * Math.cos(angle)} ${130 + radius * Math.sin(angle)}`;
  return `M${point(Math.PI * 0.75)}A${radius} ${radius} 0 1 1 ${point(Math.PI * 0.25)}`;
}

function HealthGauge({ health, apca }: { health: number; apca: number }) {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const { theme } = useChartTheme();
  const good = health >= 85;
  const track = { fill: "none", stroke: theme.border, strokeLinecap: "round" as const };
  const ticks = Array.from({ length: 28 }, (_, i) => Math.PI * (0.75 + (1.5 * i) / 27));

  return (
    <section
      className="card flex flex-col items-center p-5"
      data-testid="health-gauge"
      aria-label={`Site health ${health} of 100. Contrast pass rate ${apca} percent.`}
    >
      <h2 className="w-full font-display text-base font-semibold tracking-tight">Site health</h2>
      <div className="relative -mb-5 w-full max-w-[17rem]">
        <svg viewBox="0 0 260 250" className="w-full" aria-hidden>
          {ticks.map((angle, i) => (
            <path
              key={angle}
              d={`M${130 + 119 * Math.cos(angle)} ${130 + 119 * Math.sin(angle)}L${130 + 124 * Math.cos(angle)} ${130 + 124 * Math.sin(angle)}`}
              stroke={(i / 27) * 100 <= health ? theme.accent : theme.border}
              strokeOpacity={(i / 27) * 100 <= health ? 0.75 : 0.7}
              strokeWidth="2"
              strokeLinecap="round"
            />
          ))}
          <path d={arc(104)} {...track} strokeWidth="14" />
          <motion.path
            d={arc(104)}
            fill="none"
            stroke={good ? theme.success : theme.warning}
            strokeWidth="14"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${health} 200`}
            initial={{ strokeDashoffset: still ? 0 : health }}
            animate={{ strokeDashoffset: 0 }}
            transition={{ duration: still ? 0 : 1.1, ease: [0.16, 1, 0.3, 1] }}
          />
          <path d={arc(85)} {...track} strokeWidth="7" />
          <motion.path
            d={arc(85)}
            fill="none"
            stroke={theme.charts[1]}
            strokeWidth="7"
            strokeLinecap="round"
            pathLength={100}
            strokeDasharray={`${apca} 200`}
            initial={{ strokeDashoffset: still ? 0 : apca }}
            animate={{ strokeDashoffset: 0 }}
            transition={{ duration: still ? 0 : 1.1, delay: still ? 0 : 0.12, ease: [0.16, 1, 0.3, 1] }}
          />
        </svg>
        <div className="absolute inset-0 grid place-content-center pb-2 text-center">
          <p className="num text-[3.5rem] leading-none font-semibold tracking-[-0.06em]">{Math.round(health)}</p>
          <p className="mt-1 text-xs text-soft">of 100</p>
        </div>
      </div>
      <dl className="grid w-full grid-cols-2 gap-3 border-t border-line pt-4">
        <div>
          <dt className="flex items-center gap-2 text-xs text-soft">
            <span className={cx("size-2 rounded-full", good ? "bg-ok" : "bg-warn")} aria-hidden />
            Health score
          </dt>
          <dd className="num mt-0.5 text-lg font-semibold">{Math.round(health)}</dd>
        </div>
        <div>
          <dt className="flex items-center gap-2 text-xs text-soft">
            <span className="size-2 rounded-full" style={{ background: theme.charts[1] }} aria-hidden />
            APCA pass rate
          </dt>
          <dd className="num mt-0.5 text-lg font-semibold">{Math.round(apca)}%</dd>
        </div>
      </dl>
    </section>
  );
}

function KpiCard({
  label,
  kpi,
  value,
  unit,
  detail,
  href,
  lowerIsBetter = false,
}: {
  label: string;
  kpi: Kpi;
  value: string;
  unit?: string;
  detail?: string;
  href: string;
  lowerIsBetter?: boolean;
}) {
  const flat = Math.abs(kpi.deltaPct) < 0.5;
  const better = lowerIsBetter ? kpi.deltaPct < 0 : kpi.deltaPct > 0;
  const Arrow = flat ? Minus : kpi.deltaPct > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <Link href={href} className="card card-link flex min-w-0 flex-col p-3.5 sm:p-4">
      <span className="text-[0.8125rem] font-medium text-soft">{label}</span>
      <span className="mt-2 flex flex-wrap items-baseline gap-x-2">
        <span className="num text-3xl font-semibold tracking-[-0.05em]">
          {value}
          {unit && <span className="ml-1 text-base font-normal tracking-normal text-soft">{unit}</span>}
        </span>
        <span className={cx("num inline-flex items-center gap-0.5 text-xs", flat ? "text-dim" : better ? "text-ok" : "text-warn")}>
          <Arrow size={14} aria-hidden />
          {flat ? "Steady" : `${Math.abs(Math.round(kpi.deltaPct))}%`}
        </span>
      </span>
      <span className="mt-0.5 min-h-5 text-xs text-dim">{detail}</span>
      <span className="mt-auto block pt-2">
        <Sparkline values={kpi.spark} label={`${label} trend`} height={44} />
      </span>
    </Link>
  );
}

function UpdateBanner({
  versions,
  onUpgrade,
  onChanged,
  onBackedUp,
}: {
  versions: VersionsStatus;
  onUpgrade: () => void;
  onChanged: () => void;
  onBackedUp: () => void;
}) {
  const { isOwner } = useAdmin();
  const [backingUp, setBackingUp] = useState(false);

  const channel = versions.latestRelease?.channel ?? versions.channel;

  const handleBackup = async () => {
    if (!isOwner) return;
    setBackingUp(true);
    try {
      const rec = await api("POST /api/versions/backups", { body: { trigger: "pre-upgrade" } });
      toast(`Backup created (${formatBytes(rec.bytes)}).`);
      onBackedUp();
    } catch (cause) {
      toast(errorMessage(cause), "warn");
    } finally {
      setBackingUp(false);
    }
  };

  return (
    <section
      data-testid="dashboard-update-banner"
      aria-label="Sektor update available"
      className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/45 px-4 py-3.5"
      style={{ background: "var(--adm-accent-soft)" }}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-accent-ink" aria-hidden>
          <Sparkles size={17} />
        </span>
        <div className="min-w-0">
          <p className="text-[0.875rem] font-semibold text-ink">
            New version available: Sektor v{versions.latestVersion} ({channel})
          </p>
          <p className="num text-xs text-soft">
            Currently running v{versions.currentVersion} · Site-owned files stay untouched during upgrade
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {isOwner && (
          <Button variant="primary" size="sm" icon={ArrowUpCircle} testId="banner-upgrade-now" onClick={onUpgrade}>
            Upgrade now
          </Button>
        )}
        {isOwner && (
          <Button variant="plain" size="sm" icon={HardDrive} busy={backingUp} testId="banner-backup-first" onClick={() => void handleBackup()}>
            Backup first
          </Button>
        )}
        <Button variant="ghost" size="sm" testId="banner-what-changed" onClick={onChanged}>
          What changed
        </Button>
      </div>
    </section>
  );
}

function ChangelogModal({ release, onClose }: { release: ReleaseEntry; onClose: () => void }) {
  return (
    <Modal
      title={`What changed in Sektor v${release.version}`}
      description={`${release.channel} channel · released ${formatDate(release.releasedAt)}`}
      onClose={onClose}
      width="30rem"
      footer={<Button variant="primary" onClick={onClose}>Close</Button>}
    >
      <ul className="grid gap-2.5 text-sm text-ink">
        {release.notes.map((note, idx) => (
          <li key={idx} className="flex items-start gap-2.5">
            <span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
            <span>{note}</span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

function Breakages({ alerts, onFixed }: { alerts: RepairPacket[]; onFixed: () => void }) {
  const { canEdit } = useAdmin();
  const [busy, setBusy] = useState<string | null>(null);
  if (alerts.length === 0) {
    return (
      <div
        data-testid="breakage-strip"
        className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-ok/35 px-4 py-3"
        style={{ background: "var(--adm-success-soft)" }}
      >
        <ShieldCheck size={19} className="text-ok" aria-hidden />
        <p className="font-medium text-ink">All systems nominal</p>
        <p className="num text-[0.8125rem] text-ok">0 breakages</p>
      </div>
    );
  }
  const resolve = async (packet: RepairPacket) => {
    setBusy(packet.id);
    try {
      await api("POST /api/agents/sentinel/:id/resolve", { params: { id: packet.id } });
      toast("Marked as fixed.");
      onFixed();
    } catch (error) {
      toast(errorMessage(error), "warn");
    } finally {
      setBusy(null);
    }
  };
  return (
    <section
      data-testid="breakage-strip"
      aria-label={plural(alerts.length, "open breakage")}
      className={cx("mb-4 grid gap-3", alerts.length > 1 && "md:grid-cols-2")}
    >
      {alerts.map((packet) => (
        <article
          key={packet.id}
          className="flex min-w-0 flex-col gap-3 rounded-xl border border-bad/40 p-4"
          style={{ background: "var(--adm-danger-soft)" }}
        >
          <div className="flex items-start gap-3">
            <TriangleAlert size={18} className="mt-0.5 shrink-0 text-bad" aria-hidden />
            <div className="min-w-0">
              <h2 className="font-medium text-ink">{packet.title}</h2>
              {!packet.title.includes(packet.path) && <p className="num mt-0.5 truncate text-xs text-soft">{packet.path}</p>}
              <p className="num mt-0.5 text-xs text-soft">
                {plural(packet.count, "hit")}, {timeAgo(packet.lastSeen).toLowerCase()}
              </p>
            </div>
          </div>
          <div className="mt-auto flex flex-wrap gap-2">
            {packet.fix.href && (
              <Link href={packet.fix.href} className="btn btn-sm btn-primary">
                {packet.fix.label}
              </Link>
            )}
            {canEdit && (
              <Button size="sm" busy={busy === packet.id} onClick={() => void resolve(packet)}>
                {packet.fix.href ? "Mark as fixed" : packet.fix.label}
              </Button>
            )}
          </div>
        </article>
      ))}
    </section>
  );
}

function Traffic({ data }: { data: DashboardOverview }) {
  const [range, setRange] = useState<"7" | "14">("14");
  const { series, axis, grid, cursor, cardBg, muted } = useChartTheme();
  const rows = data.series.slice(-Number(range));
  const views = rows.reduce((sum, row) => sum + row.views, 0);
  const p95 = rows.length ? Math.round(rows.reduce((sum, row) => sum + row.p95, 0) / rows.length) : 0;
  const common = { data: rows, syncId: "traffic", margin: { top: 6, right: 8, bottom: 0, left: -12 } };
  return (
    <Panel
      title="Traffic and edge latency"
      note={data.sampleData && <SampleBadge />}
      testId="chart-traffic"
      className="xl:col-span-2"
      action={
        <Segmented
          label="Range"
          value={range}
          onChange={setRange}
          options={[
            { value: "7", label: "7 days" },
            { value: "14", label: "14 days" },
          ]}
        />
      }
    >
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <p className="text-xs text-soft">Page views</p>
        <p className="num text-xs text-soft">
          <span className="text-sm font-semibold text-ink">{formatNumber(views)}</span> total
        </p>
      </div>
      <ChartBox height={168} label={`Page views per day, ${formatNumber(views)} in ${range} days`}>
        <AreaChart {...common}>
          <CartesianGrid {...grid} />
          <XAxis dataKey="day" {...axis} tick={false} height={4} />
          <YAxis {...axis} width={52} allowDecimals={false} tickFormatter={formatCompact} />
          <Tooltip cursor={cursor} content={<ChartTip title={formatDay} format={formatNumber} />} />
          <Area
            type="monotone"
            name="Views"
            dataKey="views"
            stroke={series[0]}
            strokeWidth={2}
            fill={series[0]}
            fillOpacity={0.14}
            isAnimationActive={false}
            activeDot={{ r: 4, stroke: cardBg, strokeWidth: 2 }}
          />
        </AreaChart>
      </ChartBox>
      <div className="mt-4 mb-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-center gap-x-4">
          <p className="text-xs text-soft">Response time</p>
          <Legend items={[{ label: "p95", color: series[1] }, { label: "p50", color: muted, dashed: true }]} />
        </div>
        <p className="num text-xs text-soft">
          <span className="text-sm font-semibold text-ink">{p95} ms</span> average p95
        </p>
      </div>
      <ChartBox height={132} label={`Response time per day in milliseconds, average p95 ${p95}`}>
        <AreaChart {...common}>
          <CartesianGrid {...grid} />
          <XAxis dataKey="day" {...axis} tickFormatter={formatDay} minTickGap={28} height={22} />
          <YAxis {...axis} width={52} tickCount={4} tickFormatter={(value: number) => formatCompact(value)} />
          <Tooltip cursor={cursor} content={<ChartTip title={formatDay} format={(value) => `${Math.round(value)} ms`} />} />
          <Area
            type="monotone"
            name="p95"
            dataKey="p95"
            stroke={series[1]}
            strokeWidth={2}
            fill={series[1]}
            fillOpacity={0.12}
            isAnimationActive={false}
            activeDot={{ r: 4, stroke: cardBg, strokeWidth: 2 }}
          />
          <Area
            type="monotone"
            name="p50"
            dataKey="p50"
            stroke={muted}
            strokeWidth={1.75}
            strokeDasharray="4 4"
            fill="none"
            isAnimationActive={false}
            activeDot={{ r: 4, stroke: cardBg, strokeWidth: 2 }}
          />
        </AreaChart>
      </ChartBox>
    </Panel>
  );
}

/** Modelled share of tokens saved across the compared tasks. */
function savedShare(data: DashboardOverview): number {
  const sektor = data.tokenComparison.reduce((sum, row) => sum + row.sektor, 0);
  const naive = data.tokenComparison.reduce((sum, row) => sum + row.naive, 0);
  return naive > 0 ? Math.round((1 - sektor / naive) * 100) : 0;
}

function Tokens({ data }: { data: DashboardOverview }) {
  const { series, context, axis, grid, cardAlt, ink, muted } = useChartTheme();
  const rows = data.tokenComparison;
  const saved = savedShare(data);
  return (
    <Panel
      title="Tokens per agent task"
      note={<Badge tone="plain">Modelled</Badge>}
      testId="chart-tokens"
      className="xl:col-span-2"
      action={
        <p className="num text-xs text-soft">
          <span className="text-sm font-semibold text-ink">{saved}%</span> fewer
        </p>
      }
    >
      <div className="mb-2">
        <Legend items={[{ label: "Sektor, 5 tools", color: series[0] }, { label: "Typical server, 26 tools", color: context }]} />
      </div>
      {rows.length === 0 ? (
        <p className="text-soft">No tasks to compare yet.</p>
      ) : (
        <ChartBox height={Math.max(220, rows.length * 84)} label={`Tokens per task. Sektor uses ${saved} percent fewer tokens than a 26 tool server.`}>
          <BarChart data={rows} layout="vertical" barGap={2} barCategoryGap="26%" margin={{ top: 0, right: 52, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={grid.stroke} strokeOpacity={grid.strokeOpacity} horizontal={false} />
            <XAxis type="number" {...axis} tickFormatter={formatCompact} height={22} />
            <YAxis type="category" dataKey="task" {...axis} width={118} tick={{ fill: ink, fontSize: 12 }} />
            <Tooltip cursor={{ fill: cardAlt, opacity: 0.7 }} content={<ChartTip format={(value) => `${formatNumber(value)} tokens`} />} />
            <Bar name="Sektor" dataKey="sektor" fill={series[0]} radius={[0, 4, 4, 0]} maxBarSize={16} isAnimationActive={false}>
              <LabelList dataKey="sektor" position="right" fill={ink} fontSize={11} formatter={(value) => formatCompact(Number(value))} />
            </Bar>
            <Bar name="Typical server" dataKey="naive" fill={context} radius={[0, 4, 4, 0]} maxBarSize={16} isAnimationActive={false}>
              <LabelList dataKey="naive" position="right" fill={muted} fontSize={11} formatter={(value) => formatCompact(Number(value))} />
            </Bar>
          </BarChart>
        </ChartBox>
      )}
    </Panel>
  );
}

function Footprint({ data }: { data: DashboardOverview }) {
  const { series, context } = useChartTheme();
  const filled = data.footprint.filter((item) => item.count > 0);
  const head = filled.length > 5 ? filled.slice(0, 4) : filled;
  const other = filled.slice(head.length).reduce((sum, item) => sum + item.count, 0);
  const slices = [
    ...head.map((item, i) => ({ ...item, color: series[i] ?? context })),
    ...(other > 0 ? [{ slug: "other", label: "Other", count: other, color: context }] : []),
  ];
  const total = filled.reduce((sum, item) => sum + item.count, 0);
  return (
    <Panel title="Content footprint" testId="chart-footprint">
      {total === 0 ? (
        <Empty icon={FilePlus2} title="No content yet" />
      ) : (
        <div className="flex flex-1 flex-col items-center justify-between gap-6 sm:max-lg:flex-row">
          <div className="relative w-[17rem] max-w-full shrink-0">
            <ChartBox height={272} label={`${total} items: ${slices.map((slice) => `${slice.label} ${slice.count}`).join(", ")}`}>
              <PieChart>
                <Pie
                  data={slices}
                  dataKey="count"
                  nameKey="label"
                  innerRadius={92}
                  outerRadius={130}
                  paddingAngle={slices.length > 1 ? 2.5 : 0}
                  cornerRadius={3}
                  stroke="none"
                  startAngle={90}
                  endAngle={-270}
                  isAnimationActive={false}
                >
                  {slices.map((slice) => (
                    <Cell key={slice.slug} fill={slice.color} />
                  ))}
                </Pie>
                <Tooltip content={<ChartTip format={formatNumber} />} />
              </PieChart>
            </ChartBox>
            <div className="pointer-events-none absolute inset-0 grid place-content-center text-center">
              <p className="num text-4xl font-semibold tracking-[-0.05em]">{formatNumber(total)}</p>
              <p className="text-xs text-soft">items</p>
            </div>
          </div>
          <ul className="grid w-full min-w-0 gap-2 text-[0.8125rem]">
            {slices.map((slice) => (
              <li key={slice.slug} className="flex items-center gap-2.5">
                <span className="size-2.5 rounded-[3px]" style={{ background: slice.color }} aria-hidden />
                <span className="min-w-0 flex-1 truncate text-soft">{slice.label}</span>
                <span className="num">{slice.count}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}

const EDIT_DOCK: { label: string; href: string; icon: LucideIcon }[] = [
  { label: "New page", href: "/admin/pages?new=1", icon: FilePlus2 },
  { label: "Upload media", href: "/admin/media?upload=1", icon: Upload },
  { label: "Write post", href: "/admin/blog?new=1", icon: PenLine },
  { label: "Sectors Store", href: "/admin/store", icon: Store },
  { label: "Open playground", href: "/admin/agent/mcp", icon: Bot },
];

const VIEW_DOCK: { label: string; href: string; icon: LucideIcon }[] = [
  { label: "Sectors Store", href: "/admin/store", icon: Store },
  { label: "Open playground", href: "/admin/agent/mcp", icon: Bot },
];

export default function Dashboard() {
  const overview = useApi("GET /api/dashboard/overview");
  const { reloadStatus, modules, canEdit, siteBrand } = useAdmin();
  const [versions, setVersions] = useState<VersionsStatus | null>(null);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [changelogOpen, setChangelogOpen] = useState(false);

  const { reload } = overview;
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [reload]);

  useEffect(() => {
    let cancelled = false;
    api("GET /api/versions/status")
      .then((res) => {
        if (!cancelled) setVersions(res);
      })
      .catch(() => {
        // Silently ignore if restricted or unavailable.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const data = overview.data;
  if (!data) {
    if (overview.error) return <ErrorState message={overview.error.message} onRetry={() => void reload()} />;
    return (
      <div role="status" className="grid gap-4 lg:grid-cols-4">
        <span className="sr-only">Loading</span>
        <Skeleton className="h-80" />
        <Skeleton className="h-80 lg:col-span-3" />
        <Skeleton className="h-96 lg:col-span-4" />
      </div>
    );
  }

  const { kpis } = data;
  const dock = canEdit ? EDIT_DOCK : VIEW_DOCK;

  return (
    <>
      <PageHeader title={siteBrand.name || data.siteName}>
        <nav aria-label="Quick actions" className="flex flex-wrap gap-2">
          {dock.map(({ label, href, icon: Icon }, i) => (
            <Link key={label} href={href} className={cx("btn", i === 0 ? "btn-primary" : "btn-plain")}>
              <Icon size={16} aria-hidden />
              {label}
            </Link>
          ))}
        </nav>
      </PageHeader>

      {versions?.updateAvailable && (
        <UpdateBanner
          versions={versions}
          onUpgrade={() => setUpgradeOpen(true)}
          onChanged={() => setChangelogOpen(true)}
          onBackedUp={() => {
            void api("GET /api/versions/status").then(setVersions).catch(() => {});
          }}
        />
      )}

      <Breakages
        alerts={data.alerts}
        onFixed={() => {
          void reload();
          reloadStatus();
        }}
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(17rem,1fr)_minmax(0,3fr)]">
        <HealthGauge health={data.healthScore} apca={data.apcaPassRate} />
        <div className="grid min-w-0 grid-cols-2 gap-3 sm:gap-4">
          <KpiCard label="Pages" kpi={kpis.pages} value={formatNumber(kpis.pages.value)} href="/admin/pages" />
          <KpiCard
            label="Media files"
            kpi={kpis.media}
            value={formatNumber(kpis.media.value)}
            detail={`${formatBytes(kpis.media.bytes)} of ${formatBytes(kpis.media.quotaBytes)} used`}
            href="/admin/media"
          />
          <KpiCard
            label="Edge latency, p95"
            kpi={kpis.latencyP95}
            value={formatNumber(Math.round(kpis.latencyP95.value))}
            unit="ms"
            detail={data.sampleData ? "Sample data" : undefined}
            href="/admin"
            lowerIsBetter
          />
          <KpiCard
            label="Token savings"
            kpi={kpis.tokenSavings}
            value={String(savedShare(data))}
            unit="%"
            detail={`${formatCompact(kpis.tokenSavings.value)} tokens in 14 days, modelled`}
            href="/admin/agent/mcp"
          />
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Traffic data={data} />
        <Footprint data={data} />
        <Tokens data={data} />
        <Panel title="Recent activity">
          {data.recent.length === 0 ? (
            <p className="text-soft">Edits will show up here.</p>
          ) : (
            <ol className="relative grid gap-3.5 before:absolute before:top-2 before:bottom-2 before:left-[3px] before:w-px before:bg-line">
              {data.recent.slice(0, 6).map((item) => (
                <li key={item.id} className="relative flex gap-3 pl-5 text-[0.8125rem] leading-5">
                  <span className="absolute top-1.5 left-0 size-[7px] rounded-full bg-accent ring-4 ring-card" aria-hidden />
                  <p className="min-w-0 flex-1 break-words">
                    <span className="font-medium">{describeActivity(item.action, item.target, modules)}</span>
                    <span className="block text-xs text-dim">
                      {item.actor}, {timeAgo(item.at).toLowerCase()}
                    </span>
                  </p>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </div>

      {upgradeOpen && versions && (
        <UpgradeDrawer
          currentVersion={versions.currentVersion}
          targetVersion={versions.latestVersion}
          autoBackup={versions.config.autoBackup}
          onClose={() => setUpgradeOpen(false)}
          onFinished={() => {
            void api("GET /api/versions/status").then(setVersions).catch(() => {});
          }}
        />
      )}

      {changelogOpen && versions?.latestRelease && (
        <ChangelogModal release={versions.latestRelease} onClose={() => setChangelogOpen(false)} />
      )}
    </>
  );
}
