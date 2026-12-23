import {
  ADMIN_THEMES,
  ADMIN_THEME_IDS,
  DEFAULT_ADMIN_THEME,
  type AdminThemeDef,
  type AdminThemeId,
} from "@sektor/core";

export { ADMIN_THEMES, ADMIN_THEME_IDS, DEFAULT_ADMIN_THEME };
export type { AdminThemeDef, AdminThemeId };

export const ADMIN_THEME_STORAGE_KEY = "sektor.admin.theme";

export function isAdminThemeId(value: unknown): value is AdminThemeId {
  return typeof value === "string" && (ADMIN_THEME_IDS as readonly string[]).includes(value);
}

export function readStoredAdminTheme(): AdminThemeId {
  if (typeof window === "undefined") return DEFAULT_ADMIN_THEME;
  try {
    const stored = window.localStorage.getItem(ADMIN_THEME_STORAGE_KEY);
    if (isAdminThemeId(stored)) return stored;
  } catch {
    // Private browsing or blocked storage falls back cleanly.
  }
  return DEFAULT_ADMIN_THEME;
}

export function writeStoredAdminTheme(themeId: AdminThemeId): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ADMIN_THEME_STORAGE_KEY, themeId);
  } catch {
    // Ignore storage quota / privacy errors.
  }
}

export function applyAdminTheme(themeId: AdminThemeId): AdminThemeDef {
  const def = ADMIN_THEMES[themeId] ?? ADMIN_THEMES[DEFAULT_ADMIN_THEME];
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.dataset.adminTheme = def.id;
    root.style.colorScheme = def.mode;
    root.style.setProperty("--adm-bg", def.bg);
    root.style.setProperty("--adm-nav", def.nav);
    root.style.setProperty("--adm-card", def.card);
    root.style.setProperty("--adm-card-alt", def.cardAlt);
    root.style.setProperty("--adm-border", def.border);
    root.style.setProperty("--adm-ink", def.ink);
    root.style.setProperty("--adm-muted", def.muted);
    root.style.setProperty("--adm-accent", def.accent);
    root.style.setProperty("--adm-accent-ink", def.accentInk);
    root.style.setProperty("--adm-success", def.success);
    root.style.setProperty("--adm-warning", def.warning);
    root.style.setProperty("--adm-danger", def.danger);
    def.charts.forEach((color, idx) => {
      root.style.setProperty(`--adm-chart-${idx + 1}`, color);
    });
    const themeColorMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (themeColorMeta) themeColorMeta.content = def.bg;
    const colorSchemeMeta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
    if (colorSchemeMeta) colorSchemeMeta.content = def.mode;
  }
  writeStoredAdminTheme(def.id);
  return def;
}
