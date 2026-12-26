import { CUSTOM_THEME_CONTRAST_PAIRS, apcaContrast, type CustomAdminTheme, type CustomThemeTokens } from "@sektor/core";
import { Eye, Palette, ShieldCheck, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { toast } from "../../lib/dialog";
import { expandCustomTheme } from "../../themes/theme";
import { ThemePaletteGrid } from "../../themes/ThemeSwitcher";
import { useAdminTheme } from "../../themes/ThemeProvider";
import { Badge, Button, Panel, Segmented, cx } from "../../ui/kit";

const TOKEN_LABELS: [keyof CustomThemeTokens, string][] = [
  ["bg", "Background"], ["sidebar", "Sidebar"], ["card", "Cards"], ["border", "Borders"], ["ink", "Text"],
  ["muted", "Muted text"], ["accent", "Accent"], ["success", "Success"], ["danger", "Danger"],
];

const STARTER: CustomThemeTokens = { bg: "#0A0F14", sidebar: "#0E151C", card: "#121B24", border: "#22303D", ink: "#EAF2F8", muted: "#9FB3C4", accent: "#4FC3F7", danger: "#FF7A7A", success: "#5EE0A0" };
const HEX = /^#[0-9A-Fa-f]{6}$/;

/** Live APCA meter: one row per required pair, green when it clears the bar. */
function ContrastMeter({ tokens }: { tokens: CustomThemeTokens }) {
  const rows = CUSTOM_THEME_CONTRAST_PAIRS.map((pair) => {
    const lc = HEX.test(tokens[pair.fg]) && HEX.test(tokens[pair.bg]) ? Math.abs(apcaContrast(tokens[pair.fg], tokens[pair.bg])) : 0;
    return { ...pair, lc, ok: lc >= pair.required };
  });
  return (
    <ul className="grid gap-1.5" data-testid="apca-meter" aria-label="Contrast checks">
      {rows.map((row) => (
        <li key={row.id} className="grid grid-cols-[1fr_auto] items-center gap-x-3 text-xs">
          <span className="truncate text-soft">{row.label}</span>
          <span className={cx("num font-semibold", row.ok ? "text-ok" : "text-bad")}>Lc {row.lc.toFixed(0)} / {row.required}</span>
          <span className="col-span-2 mt-0.5 h-1 overflow-hidden rounded-full bg-raised" aria-hidden>
            <span className={cx("block h-full rounded-full", row.ok ? "bg-ok" : "bg-bad")} style={{ width: `${Math.min(100, row.lc)}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function CustomThemeBuilder({ onSaved }: { onSaved: () => void }) {
  const { previewTheme, setTheme } = useAdminTheme();
  const [name, setName] = useState("Harbor Night");
  const [mode, setMode] = useState<"dark" | "light">("dark");
  const [tokens, setTokens] = useState<CustomThemeTokens>(STARTER);
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48) || "custom";
  const valid = TOKEN_LABELS.every(([key]) => HEX.test(tokens[key]));
  const passes = valid && CUSTOM_THEME_CONTRAST_PAIRS.every((pair) => Math.abs(apcaContrast(tokens[pair.fg], tokens[pair.bg])) >= pair.required);
  const draft = useMemo(() => expandCustomTheme({ id: slug, name, mode, tokens }), [slug, name, mode, tokens]);

  useEffect(() => { if (previewing && valid) previewTheme(draft); }, [previewing, valid, draft, previewTheme]);
  useEffect(() => () => previewTheme(null), [previewTheme]);

  const save = async () => {
    setBusy(true);
    try {
      await api("POST /api/settings/custom-themes", { body: { id: slug, name, mode, tokens } });
      await setTheme(`custom:${slug}`);
      setPreviewing(false);
      toast(`${name} saved and applied.`, "ok");
      onSaved();
    } catch (error) {
      toast(errorMessage(error), "bad");
    } finally {
      setBusy(false);
    }
  };

  const togglePreview = () => {
    if (previewing) previewTheme(null);
    setPreviewing(!previewing);
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_17rem]" data-testid="custom-theme-builder">
      <div className="grid gap-4">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="grid gap-1.5">
            <span className="label">Theme name</span>
            <input className="input" value={name} maxLength={48} onChange={(event) => setName(event.target.value)} />
          </label>
          <div className="grid gap-1.5">
            <span className="label">Mode</span>
            <Segmented label="Mode" value={mode} onChange={setMode} options={[{ value: "dark", label: "Dark" }, { value: "light", label: "Light" }]} />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {TOKEN_LABELS.map(([key, label]) => (
            <div key={key} className="well flex items-center gap-2.5 px-2.5 py-2">
              <input type="color" aria-label={`${label} colour`} value={HEX.test(tokens[key]) ? tokens[key] : "#000000"} onChange={(event) => setTokens((prev) => ({ ...prev, [key]: event.target.value.toUpperCase() }))}
                className="size-8 shrink-0 cursor-pointer rounded-md border border-edge bg-transparent" />
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium text-ink">{label}</span>
                <input className="num w-full bg-transparent text-2xs text-dim outline-none" value={tokens[key]} maxLength={7} aria-label={`${label} hex`} aria-invalid={!HEX.test(tokens[key])}
                  onChange={(event) => setTokens((prev) => ({ ...prev, [key]: event.target.value }))} />
              </span>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button icon={Eye} onClick={togglePreview} disabled={!valid} testId="custom-theme-preview">{previewing ? "Stop preview" : "Preview live"}</Button>
          <Button variant="primary" icon={Palette} busy={busy} disabled={!passes} onClick={save} testId="custom-theme-save">Save and apply</Button>
        </div>
      </div>
      <div className="well grid content-start gap-3 p-3.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-ink">APCA contrast</span>
          <Badge tone={passes ? "ok" : "bad"}>{passes ? "Passes" : "Too low"}</Badge>
        </div>
        <ContrastMeter tokens={tokens} />
        <p className="text-2xs leading-4 text-dim">Body text needs |Lc| 60 or more, accents 45. The server checks the same pairs.</p>
      </div>
    </div>
  );
}

export default function Appearance() {
  const { theme, themeId, setTheme } = useAdminTheme();
  const { canEdit } = useAdmin();
  const [customs, setCustoms] = useState<CustomAdminTheme[]>([]);
  const load = () => { api("GET /api/settings/custom-themes").then(setCustoms).catch(() => setCustoms([])); };
  useEffect(load, []);

  const remove = async (id: string) => {
    try {
      if (themeId === `custom:${id}`) await setTheme("obsidian-ember");
      await api("DELETE /api/settings/custom-themes/:id", { params: { id } });
      load();
    } catch (error) {
      toast(errorMessage(error), "bad");
    }
  };

  return (
    <div className="grid gap-5" data-testid="settings-appearance">
      <Panel title="Admin theme" note={<Badge tone="ok" icon={ShieldCheck}>APCA-checked · 4 built-in</Badge>}>
        <p className="mb-4 max-w-2xl text-[0.8125rem] leading-6 text-soft">
          Two dark rooms and two daylight desks, each with its own corner radius and type. The choice {canEdit ? "syncs to this workspace." : "stays in this browser (read-only role)."}
        </p>
        <ThemePaletteGrid />
      </Panel>

      {canEdit && (
        <Panel title="Custom theme" note={<Badge tone="plain">Live preview</Badge>}>
          <CustomThemeBuilder onSaved={load} />
          {customs.length > 0 && (
            <ul className="mt-5 grid gap-2 border-t border-line pt-4 sm:grid-cols-2" aria-label="Saved custom themes">
              {customs.map((custom) => {
                const item = expandCustomTheme(custom);
                const active = themeId === item.id;
                return (
                  <li key={custom.id} className="well flex items-center gap-3 px-3 py-2.5">
                    <span className="flex h-7 w-11 shrink-0 overflow-hidden rounded-md border" style={{ borderColor: item.border, background: item.card }} aria-hidden>
                      <span className="w-3.5" style={{ background: item.nav }} />
                      <span className="m-1.5 h-1.5 w-4 self-end rounded-full" style={{ background: item.accent }} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{custom.name}</span>
                    <Button size="sm" variant={active ? "primary" : "plain"} disabled={active} onClick={() => void setTheme(item.id)}>{active ? "Active" : "Apply"}</Button>
                    <button type="button" className="icon-btn" aria-label={`Delete ${custom.name}`} onClick={() => void remove(custom.id)}><Trash2 size={15} aria-hidden /></button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      )}

      <Panel title="Active palette" note={<Badge tone="plain">{theme.name}</Badge>}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[["Canvas", theme.bg], ["Sidebar", theme.nav], ["Cards", theme.card], ["Accent", theme.accent], ["Text", theme.ink], ["Muted", theme.muted], ["Success", theme.success], ["Danger", theme.danger]].map(([label, hex]) => (
            <div key={label} className="well flex items-center gap-3 px-3 py-2.5">
              <span className="size-7 shrink-0 rounded-md border border-edge" style={{ background: hex }} aria-hidden />
              <div className="min-w-0">
                <p className="truncate text-xs font-medium text-ink">{label}</p>
                <p className="num text-2xs text-dim">{hex}</p>
              </div>
            </div>
          ))}
        </div>
      </Panel>
    </div>
  );
}
