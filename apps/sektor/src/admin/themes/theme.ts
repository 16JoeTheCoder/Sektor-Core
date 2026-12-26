import {
  ADMIN_THEMES,
  ADMIN_THEME_IDS,
  DEFAULT_ADMIN_THEME,
  apcaContrast,
  resolveAdminThemeSelection,
  type AdminThemeDef,
  type AdminThemeId,
  type AdminThemeSelection,
  type CustomAdminTheme,
  type CustomThemeTokens,
} from "@sektor/core";

export { ADMIN_THEMES, ADMIN_THEME_IDS, DEFAULT_ADMIN_THEME };
export type { AdminThemeDef, AdminThemeId, AdminThemeSelection };

/** A built-in theme or a custom one expanded to the same shape. */
export type ResolvedAdminTheme = Omit<AdminThemeDef, "id"> & { id: AdminThemeSelection; custom: boolean };

export const ADMIN_THEME_STORAGE_KEY = "sektor.admin.theme";
const VARS_STORAGE_KEY = "sektor.admin.theme.vars";

export function isAdminThemeId(value: unknown): value is AdminThemeId {
  return typeof value === "string" && (ADMIN_THEME_IDS as readonly string[]).includes(value);
}

const hex = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0");
/** Mixes two #RRGGBB colours; `t` is the share of `b`. */
export function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (shift: number) => ((pa >> shift) & 255) * (1 - t) + ((pb >> shift) & 255) * t;
  return `#${hex(ch(16))}${hex(ch(8))}${hex(ch(0))}`.toUpperCase();
}

/** Expands the nine custom tokens into a full theme (raised cards, warning, chart series, accent ink). */
export function expandCustomTheme(custom: Pick<CustomAdminTheme, "id" | "name" | "mode" | "tokens">): ResolvedAdminTheme {
  const t: CustomThemeTokens = custom.tokens;
  const accentInk = Math.abs(apcaContrast("#FFFFFF", t.accent)) >= Math.abs(apcaContrast("#0B0B0D", t.accent)) ? "#FFFFFF" : "#0B0B0D";
  const warning = mixHex(t.danger, t.success, 0.45);
  return {
    id: `custom:${custom.id}`,
    custom: true,
    name: custom.name,
    mode: custom.mode,
    description: "Your custom palette.",
    bg: t.bg,
    nav: t.sidebar,
    card: t.card,
    cardAlt: mixHex(t.card, t.ink, custom.mode === "dark" ? 0.06 : 0.04),
    border: t.border,
    ink: t.ink,
    muted: t.muted,
    accent: t.accent,
    accentInk,
    success: t.success,
    warning,
    danger: t.danger,
    charts: [t.accent, t.ink, t.success, warning, t.muted],
    radius: 8,
    font: "grotesk",
  };
}

export function builtInTheme(id: AdminThemeId): ResolvedAdminTheme {
  return { ...ADMIN_THEMES[id], custom: false };
}

function readStorage(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Private browsing or a full quota just skips the pre-paint cache.
  }
}

/** The theme to paint before the server answers: the saved built-in, or the cached custom palette. */
export function readStoredAdminTheme(): ResolvedAdminTheme {
  if (typeof window === "undefined") return builtInTheme(DEFAULT_ADMIN_THEME);
  const selection = resolveAdminThemeSelection(readStorage(ADMIN_THEME_STORAGE_KEY));
  if (selection && isAdminThemeId(selection)) return builtInTheme(selection);
  if (selection) {
    try {
      const cached = JSON.parse(readStorage(VARS_STORAGE_KEY) ?? "null") as { theme?: ResolvedAdminTheme } | null;
      if (cached?.theme?.id === selection) return cached.theme;
    } catch {
      // A corrupt cache falls back to the default.
    }
  }
  return builtInTheme(DEFAULT_ADMIN_THEME);
}

const VAR_MAP: [keyof ResolvedAdminTheme, string][] = [
  ["bg", "--adm-bg"], ["nav", "--adm-nav"], ["card", "--adm-card"], ["cardAlt", "--adm-card-alt"], ["border", "--adm-border"],
  ["ink", "--adm-ink"], ["muted", "--adm-muted"], ["accent", "--adm-accent"], ["accentInk", "--adm-accent-ink"],
  ["success", "--adm-success"], ["warning", "--adm-warning"], ["danger", "--adm-danger"],
];

/**
 * Built-in themes are pure CSS (`data-admin-theme`); a custom theme sets the same variables inline.
 * Either way the choice is cached so the next load paints before React boots.
 */
export function applyAdminTheme(theme: ResolvedAdminTheme): ResolvedAdminTheme {
  if (typeof document === "undefined") return theme;
  const root = document.documentElement;
  for (const [, name] of VAR_MAP) root.style.removeProperty(name);
  for (let i = 1; i <= 5; i++) root.style.removeProperty(`--adm-chart-${i}`);
  root.style.colorScheme = theme.mode;
  if (theme.custom) {
    root.dataset.adminTheme = "custom";
    const vars: Record<string, string> = { mode: theme.mode };
    for (const [key, name] of VAR_MAP) {
      root.style.setProperty(name, String(theme[key]));
      vars[name] = String(theme[key]);
    }
    theme.charts.forEach((color, idx) => root.style.setProperty(`--adm-chart-${idx + 1}`, color));
    writeStorage(VARS_STORAGE_KEY, JSON.stringify({ ...vars, theme }));
  } else {
    root.dataset.adminTheme = theme.id;
    writeStorage(VARS_STORAGE_KEY, null);
  }
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute("content", theme.bg);
  document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.setAttribute("content", theme.mode);
  writeStorage(ADMIN_THEME_STORAGE_KEY, theme.id);
  return theme;
}
