import { ShieldCheck } from "lucide-react";
import { useAdmin } from "../../lib/context";
import { ThemePaletteGrid } from "../../themes/ThemeSwitcher";
import { useAdminTheme } from "../../themes/ThemeProvider";
import { Badge, Panel } from "../../ui/kit";

export default function Appearance() {
  const { theme } = useAdminTheme();
  const { canEdit } = useAdmin();

  return (
    <div className="grid gap-5" data-testid="settings-appearance">
      <Panel
        title="Admin Console Theme"
        note={<Badge tone="ok" icon={ShieldCheck}>APCA-Verified · 5 Fixed Palettes</Badge>}
      >
        <p className="mb-4 max-w-2xl text-[0.8125rem] leading-6 text-soft">
          Choose between three dark control rooms and two daylight drafting surfaces. Every surface, input, modal, badge, Store artwork, and chart series updates immediately and syncs {canEdit ? "to your workspace settings." : "locally in your browser (read-only role)."}
        </p>
        <ThemePaletteGrid />
      </Panel>

      <Panel title="Active Palette Tokens" note={<Badge tone="plain">{theme.name}</Badge>}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Canvas", theme.bg],
            ["Navigation", theme.nav],
            ["Card Surface", theme.card],
            ["Accent", theme.accent],
            ["Primary Ink", theme.ink],
            ["Muted Ink", theme.muted],
            ["Success", theme.success],
            ["Danger", theme.danger],
          ].map(([label, hex]) => (
            <div key={label} className="well flex items-center gap-3 px-3 py-2.5">
              <span
                className="size-7 shrink-0 rounded-md border border-edge"
                style={{ background: hex }}
                aria-hidden
              />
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
