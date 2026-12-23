import { apcaContrast, checkTheme, DEFAULT_THEME, THEME_CONTRAST_PAIRS, THEME_FONTS, type ContrastCheck, type ThemeTokens } from "@sektor/core";
import { Check, RotateCcw, TriangleAlert, Wand2 } from "lucide-react";
import { useEffect, useId, useMemo, useState, type CSSProperties } from "react";
import { themeVars } from "../../../components/theme-vars";
import { ColorInput } from "../../fields/FieldForm";
import { api, errorMessage, isCode } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { toast } from "../../lib/dialog";
import { SMALL, useMediaQuery } from "../../lib/media-query";
import { useUnsavedGuard } from "../../lib/router";
import { useApi } from "../../lib/use-api";
import { Badge, Button, cx, ErrorState, Field, Panel, Range, Skeleton } from "../../ui/kit";

const COLORS: { key: "canvas" | "surface" | "ink" | "muted" | "accent" | "accentInk" | "border"; label: string }[] = [
  { key: "canvas", label: "Canvas" }, { key: "surface", label: "Surface" }, { key: "ink", label: "Text" }, { key: "muted", label: "Muted text" }, { key: "accent", label: "Accent" }, { key: "accentInk", label: "Text on accent" }, { key: "border", label: "Border" },
];
const FG = ["ink", "muted", "accent", "accentInk"] as const;
const BG = ["canvas", "surface", "accent"] as const;
const nameOf = (key: string) => COLORS.find((color) => color.key === key)?.label ?? key;

const toHex = (rgb: number[]) => `#${rgb.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
/** Moves a text color toward white or black, whichever reaches the required contrast first. */
function nudge(tokens: ThemeTokens, key: (typeof FG)[number]): string {
  const rgb = [1, 3, 5].map((at) => Number.parseInt(tokens[key].slice(at, at + 2), 16));
  const pairs = THEME_CONTRAST_PAIRS.filter((pair) => pair.fg === key);
  for (let step = 1; step <= 50; step += 1) for (const end of [255, 0]) {
    const color = toHex(rgb.map((value) => value + ((end - value) * step) / 50));
    if (pairs.every((pair) => Math.abs(apcaContrast(color, String(tokens[pair.bg]))) >= pair.required)) return color;
  }
  return tokens[key];
}

function Verdict({ check }: { check: ContrastCheck }) {
  const Icon = check.pass ? Check : TriangleAlert;
  return <div className="flex items-center justify-between gap-2 px-3 py-1.5 whitespace-nowrap"><span className="num text-xs font-semibold">Lc {Math.abs(Math.round(check.lc))}</span><span className={cx("flex items-center gap-1 text-2xs", check.pass ? "text-ok" : "text-warn")}><Icon size={12} aria-hidden />{check.pass ? "Pass" : "Fail"}, needs {check.required}</span></div>;
}

function Matrix({ tokens, checks }: { tokens: ThemeTokens; checks: ContrastCheck[] }) {
  const small = useMediaQuery(SMALL);
  if (small) {
    return (
      <ul data-testid="contrast-matrix" aria-label="Contrast matrix" className="grid gap-2">
        {checks.map((check) => (
          <li key={check.id} data-testid={`contrast-${check.id}`} className={cx("overflow-hidden rounded-lg border", check.pass ? "border-line" : "border-warn")}>
            <div className="flex items-center justify-between gap-3 px-3 py-2" style={{ background: String(tokens[check.bg]), color: String(tokens[check.fg]) }}><span className="text-[0.8125rem]">{check.label}</span><span className="text-lg leading-6 font-semibold" aria-hidden>Aa</span></div>
            <Verdict check={check} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div data-testid="contrast-matrix" className="relative overflow-x-auto" tabIndex={0} role="region" aria-label="Contrast matrix">
      <table className="w-full min-w-[36rem] border-separate border-spacing-1.5 text-left">
        <caption className="sr-only">APCA contrast for each text color on each background</caption>
        <thead><tr><td />{BG.map((bg) => <th key={bg} scope="col" className="px-1 pb-1 text-xs font-medium text-soft">on {nameOf(bg).toLowerCase()}</th>)}</tr></thead>
        <tbody>{FG.map((fg) => (
          <tr key={fg}><th scope="row" className="w-24 pr-2 text-xs font-medium text-soft">{nameOf(fg)}</th>
            {BG.map((bg) => {
              const check = checks.find((item) => item.fg === fg && item.bg === bg);
              if (!check) return <td key={bg} className="rounded-lg border border-dashed border-line px-3 py-2.5 text-xs text-dim">Not used</td>;
              return (
                <td key={bg} data-testid={`contrast-${check.id}`} className={cx("rounded-lg border p-0", check.pass ? "border-line" : "border-warn")}>
                  <div className="flex items-center justify-between gap-2 rounded-t-[7px] px-3 py-2" style={{ background: tokens[bg], color: tokens[fg] }}><span className="text-lg leading-6 font-semibold">Aa</span><span className="text-xs">Sample</span></div>
                  <Verdict check={check} />
                </td>
              );
            })}</tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function ThemePreview({ tokens }: { tokens: ThemeTokens }) {
  const installed = (name: string) => (name === "System" ? "system-ui" : `"${name} Variable", "${name}"`);
  const style = { ...themeVars(tokens), background: tokens.canvas, color: tokens.ink, borderColor: tokens.border, fontFamily: installed(tokens.fontBody) } as CSSProperties;
  return (
    <div className="overflow-hidden rounded-xl border" style={style}>
      <div className="flex items-center justify-between border-b px-5 py-3 text-xs" style={{ borderColor: tokens.border }}><span className="text-sm font-bold" style={{ fontFamily: installed(tokens.fontDisplay) }}>Your site</span><span style={{ color: tokens.muted }}>Product, Pricing, Blog</span></div>
      <div className="p-5">
        <p className="text-[1.75rem] leading-8 font-semibold tracking-[-0.03em]" style={{ fontFamily: installed(tokens.fontDisplay) }}>Headlines use this font</p>
        <p className="mt-2 text-sm" style={{ color: tokens.muted }}>Supporting text sits under the headline in the muted color, so check that it stays easy to read.</p>
        <div className="mt-4 flex flex-wrap gap-2 text-sm font-semibold"><span className="px-4 py-2" style={{ background: tokens.accent, color: tokens.accentInk, borderRadius: tokens.radius }}>Main button</span><span className="border px-4 py-2" style={{ borderColor: tokens.muted, borderRadius: tokens.radius }}>Second button</span></div>
        <div className="mt-5 border p-4" style={{ background: tokens.surface, borderColor: tokens.border, borderRadius: tokens.radius * 1.2 }}><p className="text-sm font-semibold">A card on the surface color</p><p className="mt-1 text-sm" style={{ color: tokens.muted }}>With muted text and <span style={{ color: tokens.accent }} className="underline">an accent link</span>.</p></div>
      </div>
    </div>
  );
}

export default function Theme() {
  const { isOwner, canEdit, reloadStatus } = useAdmin();
  const theme = useApi("GET /api/settings/theme");
  const ids = { radius: useId(), display: useId(), body: useId(), color: useId() };
  const [tokens, setTokens] = useState<ThemeTokens | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (theme.data && !theme.loading) setTokens((current) => current ?? theme.data?.tokens ?? null); }, [theme.data, theme.loading]);
  const checks = useMemo(() => (tokens ? checkTheme(tokens) : []), [tokens]);
  const dirty = tokens !== null && theme.data !== undefined && JSON.stringify(tokens) !== JSON.stringify(theme.data.tokens);
  useUnsavedGuard(dirty);
  if (!theme.data || !tokens) return theme.error ? <ErrorState message={theme.error.message} onRetry={() => void theme.reload()} /> : <Skeleton className="h-[32rem]" />;
  const set = (patch: Partial<ThemeTokens>) => setTokens((current) => (current ? { ...current, ...patch } : current));
  const failing = checks.filter((check) => !check.pass);
  const editable = isOwner || canEdit;
  const save = async () => {
    setBusy(true);
    try {
      const next = await api("PUT /api/settings/theme", { body: { _rev: theme.data?._rev ?? 0, tokens } });
      theme.set(next);
      setTokens(next.tokens);
      toast("Theme saved. The live site uses it now.");
      reloadStatus();
    } catch (error) {
      if (isCode(error, "REV_CONFLICT")) { await theme.reload(); toast("The theme changed elsewhere. Your colors are still here, so save again to apply them.", "warn"); }
      else toast(isCode(error, "CONTRAST_BLOCKED") ? "Not saved. Some text would be too hard to read." : errorMessage(error), "warn");
    } finally { setBusy(false); }
  };
  const fix = () => { let next = tokens; for (const key of FG) if (checks.some((check) => check.fg === key && !check.pass)) next = { ...next, [key]: nudge(next, key) }; setTokens(next); };
  return (
    <div className="grid gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
      <Panel title="Tokens">
        <div className="grid gap-x-4 gap-y-5 sm:grid-cols-2 xl:grid-cols-1">
          {COLORS.map(({ key, label }) => <Field key={key} label={label} id={`${ids.color}-${key}`}><ColorInput id={`${ids.color}-${key}`} label={label} testId={`theme-${key}`} value={tokens[key]} disabled={!editable} onChange={(value) => set({ [key]: value })} /></Field>)}
          <Field label="Corner radius" id={ids.radius} trailing={<span className="num text-xs text-soft">{tokens.radius} px</span>}><Range id={ids.radius} label="Corner radius" testId="theme-radius" min={0} max={32} value={tokens.radius} onChange={(radius) => set({ radius })} /></Field>
          <Field label="Headline font" id={ids.display}><select id={ids.display} className="input" disabled={!editable} value={tokens.fontDisplay} onChange={(event) => set({ fontDisplay: event.target.value as ThemeTokens["fontDisplay"] })}>{THEME_FONTS.map((font) => <option key={font}>{font}</option>)}</select></Field>
          <Field label="Body font" id={ids.body}><select id={ids.body} className="input" disabled={!editable} value={tokens.fontBody} onChange={(event) => set({ fontBody: event.target.value as ThemeTokens["fontBody"] })}>{THEME_FONTS.map((font) => <option key={font}>{font}</option>)}</select></Field>
        </div>
      </Panel>
      <div className="grid min-w-0 content-start gap-4">
        <div className={cx("top-16 z-10 flex flex-wrap items-center gap-3 rounded-xl sm:sticky border px-4 py-3", failing.length ? "border-warn/50" : "border-line bg-card")} style={failing.length ? { background: "var(--adm-warning-soft)" } : undefined}>
          <p className="min-w-0 flex-1 basis-52 text-[0.8125rem]">{failing.length ? <><span className="font-semibold text-warn">Can't save yet.</span> {failing.map((check) => check.label).join(", ")} {failing.length === 1 ? "is" : "are"} too faint.</> : <span className="flex items-center gap-2"><Badge tone="ok" icon={Check}>All pairs pass</Badge>{dirty ? "Ready to save" : ""}</span>}</p>
          <div className="flex flex-wrap gap-2">{failing.length > 0 && <Button icon={Wand2} disabled={!editable} onClick={fix}>Fix contrast</Button>}{dirty && <Button variant="ghost" onClick={() => setTokens(theme.data?.tokens ?? DEFAULT_THEME)}>Discard</Button>}<Button variant="ghost" icon={RotateCcw} disabled={!editable} onClick={() => setTokens(DEFAULT_THEME)}>Defaults</Button>
            <Button testId="theme-save" variant="primary" busy={busy} disabled={!editable || !dirty || failing.length > 0} onClick={() => void save()}>Save theme</Button></div>
        </div>
        <Panel title="Contrast matrix"><Matrix tokens={tokens} checks={checks} /></Panel>
        <Panel title="Preview"><ThemePreview tokens={tokens} /></Panel>
      </div>
    </div>
  );
}
