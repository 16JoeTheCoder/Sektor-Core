import { Check, Moon, Palette, ShieldCheck, Sun } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Badge, cx } from "../ui/kit";
import type { CustomAdminTheme } from "@sektor/core";
import { api } from "../lib/api";
import { ADMIN_THEMES, ADMIN_THEME_IDS, expandCustomTheme, type AdminThemeSelection } from "./theme";
import { useAdminTheme } from "./ThemeProvider";

export function ThemeSwitcher({ className }: { className?: string }) {
  const { themeId, theme, setTheme } = useAdminTheme();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [customs, setCustoms] = useState<CustomAdminTheme[]>([]);

  useEffect(() => {
    if (!open) return;
    api("GET /api/settings/custom-themes").then(setCustoms).catch(() => setCustoms([]));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const pick = (id: AdminThemeSelection) => {
    void setTheme(id);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className={cx("relative", className)}>
      <button
        type="button"
        data-theme-switch
        data-testid="theme-switcher"
        aria-label={`Switch admin theme (current: ${theme.name})`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((prev) => !prev)}
        className="btn btn-plain btn-sm min-h-9 gap-2 px-2.5 max-lg:min-h-11 max-lg:min-w-11"
      >
        <span
          className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-edge"
          style={{ background: theme.accent }}
          aria-hidden
        />
        <Palette size={14} className="shrink-0 text-dim sm:hidden" aria-hidden />
        <span className="hidden whitespace-nowrap sm:inline">{theme.name}</span>
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Choose admin theme"
          data-testid="theme-switcher-menu"
          className="anim-rise absolute top-full right-0 z-50 mt-2 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-edge bg-card p-2 text-ink shadow-2xl"
          style={{ boxShadow: "var(--adm-shadow-pop)" }}
        >
          <div className="flex items-center justify-between px-2.5 pt-1 pb-2">
            <span className="text-2xs font-semibold tracking-wider text-dim uppercase">Admin Theme</span>
            <span className="inline-flex items-center gap-1 text-2xs text-dim">
              <ShieldCheck size={12} className="text-ok" aria-hidden />
              APCA
            </span>
          </div>
          <div className="grid gap-1">
            {ADMIN_THEME_IDS.map((id) => {
              const item = ADMIN_THEMES[id];
              const active = id === themeId;
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  data-theme-option={id}
                  data-testid={`theme-option-${id}`}
                  onClick={() => pick(id)}
                  className={cx(
                    "flex min-h-11 w-full items-center gap-3 rounded-lg border px-2.5 py-2 text-left transition-colors",
                    active
                      ? "border-accent bg-raised text-ink"
                      : "border-transparent text-soft hover:bg-raised hover:text-ink",
                  )}
                >
                  <span
                    className="flex h-7 w-10 shrink-0 overflow-hidden rounded-md border"
                    style={{ borderColor: item.border, background: item.bg }}
                    aria-hidden
                  >
                    <span className="w-3" style={{ background: item.nav }} />
                    <span className="flex flex-1 flex-col justify-between p-1" style={{ background: item.card }}>
                      <span className="h-1 w-4 rounded-full" style={{ background: item.ink, opacity: 0.7 }} />
                      <span className="h-1.5 w-3 rounded-full" style={{ background: item.accent }} />
                    </span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.8125rem] font-medium text-ink">{item.name}</span>
                    <span className="flex items-center gap-1 text-2xs text-dim">
                      {item.mode === "dark" ? <Moon size={10} aria-hidden /> : <Sun size={10} aria-hidden />}
                      {item.mode === "dark" ? "Dark" : "Light"}
                    </span>
                  </span>
                  {active && <Check size={15} className="shrink-0 text-accent" aria-hidden />}
                </button>
              );
            })}
          </div>
          {customs.length > 0 && (
            <div className="mt-1 grid gap-1 border-t border-line pt-2">
              <span className="px-2.5 text-2xs font-semibold tracking-wider text-dim uppercase">Custom</span>
              {customs.map((custom) => {
                const item = expandCustomTheme(custom);
                const active = item.id === themeId;
                return (
                  <button key={item.id} type="button" role="menuitemradio" aria-checked={active} data-theme-option={item.id} onClick={() => pick(item.id)}
                    className={cx("flex min-h-10 w-full items-center gap-3 rounded-lg border px-2.5 py-1.5 text-left transition-colors", active ? "border-accent bg-raised text-ink" : "border-transparent text-soft hover:bg-raised hover:text-ink")}>
                    <span className="flex h-6 w-10 shrink-0 overflow-hidden rounded-md border" style={{ borderColor: item.border, background: item.card }} aria-hidden>
                      <span className="w-3" style={{ background: item.nav }} />
                      <span className="m-1 h-1.5 w-4 self-end rounded-full" style={{ background: item.accent }} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-ink">{item.name}</span>
                    {active && <Check size={15} className="shrink-0 text-accent" aria-hidden />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ThemePaletteGrid() {
  const { themeId, setTheme, saving } = useAdminTheme();

  return (
    <div
      role="radiogroup"
      aria-label="Admin appearance theme"
      className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      data-testid="appearance-theme-grid"
    >
      {ADMIN_THEME_IDS.map((id) => {
        const item = ADMIN_THEMES[id];
        const active = id === themeId;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={saving}
            data-theme-card={id}
            data-testid={`theme-card-${id}`}
            onClick={() => void setTheme(id)}
            className={cx(
              "group flex min-w-0 flex-col gap-3 rounded-xl border p-3.5 text-left transition-colors",
              active
                ? "border-accent bg-raised ring-1 ring-accent"
                : "border-line bg-card hover:border-edge hover:bg-raised/60",
            )}
          >
            {/* Mini workspace preview */}
            <div
              className="flex h-24 w-full overflow-hidden rounded-lg border"
              style={{ background: item.bg, borderColor: item.border }}
              aria-hidden
            >
              <div
                className="flex w-11 shrink-0 flex-col gap-1.5 border-r p-2"
                style={{ background: item.nav, borderColor: item.border }}
              >
                <span className="h-2 w-6 rounded-sm" style={{ background: item.ink, opacity: 0.85 }} />
                <span className="mt-1 h-1.5 w-7 rounded-sm" style={{ background: item.accent }} />
                <span className="h-1.5 w-6 rounded-sm" style={{ background: item.muted, opacity: 0.45 }} />
                <span className="h-1.5 w-5 rounded-sm" style={{ background: item.muted, opacity: 0.35 }} />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-2 p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="h-2 w-16 rounded-sm" style={{ background: item.ink, opacity: 0.9 }} />
                  <span
                    className="h-3.5 w-10 rounded-full"
                    style={{ background: item.accent }}
                  />
                </div>
                <div className="grid flex-1 grid-cols-2 gap-1.5">
                  <div
                    className="flex flex-col justify-between rounded-md border p-1.5"
                    style={{ background: item.card, borderColor: item.border }}
                  >
                    <span className="h-1.5 w-8 rounded-sm" style={{ background: item.muted, opacity: 0.6 }} />
                    <div className="flex items-end gap-0.5">
                      {item.charts.map((c, idx) => (
                        <span
                          key={c}
                          className="w-1.5 rounded-t-xs"
                          style={{ background: c, height: `${8 + ((idx * 5) % 14)}px` }}
                        />
                      ))}
                    </div>
                  </div>
                  <div
                    className="flex flex-col justify-between rounded-md border p-1.5"
                    style={{ background: item.cardAlt, borderColor: item.border }}
                  >
                    <span className="h-1.5 w-10 rounded-sm" style={{ background: item.ink, opacity: 0.7 }} />
                    <span className="h-1.5 w-7 rounded-sm" style={{ background: item.success }} />
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="font-display text-sm font-semibold text-ink">{item.name}</span>
              <Badge tone={active ? "info" : "plain"} icon={active ? Check : item.mode === "dark" ? Moon : Sun}>
                {active ? "Active" : item.mode === "dark" ? "Dark" : "Light"}
              </Badge>
            </div>
            <p className="text-xs leading-5 text-soft">{item.description}</p>
            <div className="mt-auto flex items-center gap-1.5 pt-1">
              {[item.bg, item.card, item.accent, item.success, item.warning, item.danger].map((swatch, idx) => (
                <span
                  key={`${id}-${idx}`}
                  className="size-3.5 rounded-full border"
                  style={{ background: swatch, borderColor: item.border }}
                  aria-hidden
                />
              ))}
              <span className="num ml-auto text-2xs text-dim">APCA ≥ 60</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}
