import type { ReactNode } from "react";
import { Area, AreaChart, ResponsiveContainer } from "recharts";
import type { TooltipContentProps } from "recharts";
import { useAdminTheme } from "../themes/ThemeProvider";

/** Default CSS-variable-backed chart palette for backwards-compatible static imports. */
export const SERIES = [
  "var(--adm-chart-1, #3B82F6)",
  "var(--adm-chart-2, #38BDF8)",
  "var(--adm-chart-3, #34D399)",
  "var(--adm-chart-4, #FBBF24)",
  "var(--adm-chart-5, #A78BFA)",
] as const;
export const CONTEXT = "var(--adm-muted, #64748B)";
export const AXIS = { stroke: "var(--adm-border, #1F3050)", tick: { fill: "var(--adm-muted, #94A3B8)", fontSize: 11 }, tickLine: false, axisLine: false } as const;
export const GRID = { stroke: "var(--adm-border, #1F3050)", strokeOpacity: 0.65, vertical: false } as const;
export const CURSOR = { stroke: "var(--adm-accent, #3B82F6)", strokeWidth: 1 } as const;

/** Reactive theme-resolved Recharts palette & props for crisp rendering across all 5 APCA themes. */
export function useChartTheme() {
  const { theme } = useAdminTheme();
  return {
    theme,
    series: theme.charts,
    context: theme.muted,
    axis: {
      stroke: theme.border,
      tick: { fill: theme.muted, fontSize: 11 },
      tickLine: false as const,
      axisLine: false as const,
    },
    grid: {
      stroke: theme.border,
      strokeOpacity: theme.mode === "light" ? 0.85 : 0.6,
      vertical: false as const,
    },
    cursor: {
      stroke: theme.accent,
      strokeWidth: 1,
    },
    cardBg: theme.card,
    cardAlt: theme.cardAlt,
    ink: theme.ink,
    muted: theme.muted,
  };
}

type TipProps = Partial<TooltipContentProps<number, string>> & { format?: (value: number, name: string) => string; title?: (label: string) => string };
export function ChartTip({ active, payload, label, format = String, title }: TipProps) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div
      className="rounded-lg border border-edge bg-card px-3 py-2 text-xs text-ink"
      style={{ boxShadow: "var(--adm-shadow-pop)" }}
    >
      {label !== undefined && <p className="mb-1 font-medium text-ink">{title ? title(String(label)) : String(label)}</p>}
      {payload.map((entry) => (
        <p key={String(entry.name)} className="flex items-center gap-2 text-soft">
          <span className="h-0.5 w-3 rounded-full" style={{ background: entry.color ?? CONTEXT }} aria-hidden />
          {String(entry.name)}
          <span className="num ml-auto pl-4 text-ink">{format(Number(entry.value), String(entry.name))}</span>
        </p>
      ))}
    </div>
  );
}

export function Legend({ items }: { items: { label: string; color: string; dashed?: boolean }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-soft">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span className="w-3.5 border-t-2" style={{ borderColor: item.color, borderStyle: item.dashed ? "dashed" : "solid" }} aria-hidden />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/** Fixed-height parent so Recharts always has a size to measure. */
export function ChartBox({ height, label, children }: { height: number; label: string; children: ReactNode }) {
  return (
    <div role="img" aria-label={label} className="w-full min-w-0" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%" minWidth={40} initialDimension={{ width: 320, height }}>
        {children as React.ReactElement}
      </ResponsiveContainer>
    </div>
  );
}

export function Sparkline({ values, label, height = 40, color }: { values: number[]; label: string; height?: number; color?: string }) {
  const { series } = useChartTheme();
  const stroke = color ?? series[0];
  const data = values.map((value, i) => ({ i, value }));
  return (
    <ChartBox height={height} label={label}>
      <AreaChart data={data} margin={{ top: 3, right: 2, bottom: 0, left: 2 }} accessibilityLayer={false}>
        <Area type="monotone" dataKey="value" stroke={stroke} strokeWidth={1.75} fill={stroke} fillOpacity={0.14} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ChartBox>
  );
}

export const SampleBadge = () => <span className="badge font-sans font-medium tracking-normal">Sample data</span>;
