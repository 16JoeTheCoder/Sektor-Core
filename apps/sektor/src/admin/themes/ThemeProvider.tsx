import type { AdminThemeState, CustomAdminTheme } from "@sektor/core";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, errorMessage, isCode } from "../lib/api";
import { toast } from "../lib/dialog";
import {
  DEFAULT_ADMIN_THEME,
  applyAdminTheme,
  builtInTheme,
  expandCustomTheme,
  isAdminThemeId,
  readStoredAdminTheme,
  type AdminThemeSelection,
  type ResolvedAdminTheme,
} from "./theme";

export interface AdminThemeContextValue {
  themeId: AdminThemeSelection;
  theme: ResolvedAdminTheme;
  saving: boolean;
  setTheme: (next: AdminThemeSelection) => Promise<void>;
  /** Paints a palette without saving it (live preview in the theme builder). */
  previewTheme: (theme: ResolvedAdminTheme | null) => void;
}

const AdminThemeContext = createContext<AdminThemeContextValue | null>(null);

const resolveState = (state: AdminThemeState): ResolvedAdminTheme | null => {
  if (isAdminThemeId(state.themeId)) return builtInTheme(state.themeId);
  return state.custom ? expandCustomTheme(state.custom as CustomAdminTheme) : null;
};

export function AdminThemeProvider({
  authenticated = false,
  persistRemote = false,
  children,
}: {
  authenticated?: boolean;
  persistRemote?: boolean;
  children: ReactNode;
}) {
  const [theme, setThemeState] = useState<ResolvedAdminTheme>(() => applyAdminTheme(readStoredAdminTheme()));
  const [saving, setSaving] = useState(false);

  const commit = useCallback((next: ResolvedAdminTheme) => setThemeState(applyAdminTheme(next)), []);

  useEffect(() => {
    if (!authenticated) return;
    let cancelled = false;
    api("GET /api/settings/admin-theme")
      .then((res) => {
        const next = resolveState(res);
        if (!cancelled && next) commit(next);
      })
      .catch(() => {
        // Keep the local theme if the endpoint is unavailable.
      });
    return () => { cancelled = true; };
  }, [authenticated, commit]);

  const setTheme = useCallback(async (next: AdminThemeSelection) => {
    if (isAdminThemeId(next)) commit(builtInTheme(next));
    if (!authenticated || !persistRemote) return;
    setSaving(true);
    try {
      const resolved = resolveState(await api("PUT /api/settings/admin-theme", { body: { themeId: next } }));
      if (resolved) commit(resolved);
    } catch (error) {
      if (!isCode(error, "FORBIDDEN") && !isCode(error, "UNAUTHORIZED")) toast(`Theme applied locally (${errorMessage(error)})`, "warn");
    } finally {
      setSaving(false);
    }
  }, [authenticated, persistRemote, commit]);

  // Stable identity: a preview cleanup must restore the theme current at that moment, not the one it closed over.
  const current = useRef(theme);
  current.current = theme;
  const previewTheme = useCallback((preview: ResolvedAdminTheme | null) => { applyAdminTheme(preview ?? current.current); }, []);

  const value = useMemo<AdminThemeContextValue>(() => ({ themeId: theme.id, theme, saving, setTheme, previewTheme }), [theme, saving, setTheme, previewTheme]);
  return <AdminThemeContext.Provider value={value}>{children}</AdminThemeContext.Provider>;
}

export function useAdminTheme(): AdminThemeContextValue {
  const ctx = useContext(AdminThemeContext);
  if (ctx) return ctx;
  return { themeId: DEFAULT_ADMIN_THEME, theme: builtInTheme(DEFAULT_ADMIN_THEME), saving: false, setTheme: async () => {}, previewTheme: () => {} };
}
