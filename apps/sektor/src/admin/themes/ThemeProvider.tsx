import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, errorMessage, isCode } from "../lib/api";
import { toast } from "../lib/dialog";
import {
  ADMIN_THEMES,
  DEFAULT_ADMIN_THEME,
  applyAdminTheme,
  isAdminThemeId,
  readStoredAdminTheme,
  type AdminThemeDef,
  type AdminThemeId,
} from "./theme";

export interface AdminThemeContextValue {
  themeId: AdminThemeId;
  theme: AdminThemeDef;
  saving: boolean;
  setTheme: (next: AdminThemeId) => Promise<void>;
}

const AdminThemeContext = createContext<AdminThemeContextValue | null>(null);

export function AdminThemeProvider({
  authenticated = false,
  persistRemote = false,
  children,
}: {
  authenticated?: boolean;
  persistRemote?: boolean;
  children: ReactNode;
}) {
  const [themeId, setThemeId] = useState<AdminThemeId>(() => {
    const initial = readStoredAdminTheme();
    applyAdminTheme(initial);
    return initial;
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    applyAdminTheme(themeId);
  }, [themeId]);

  useEffect(() => {
    if (!authenticated) return;
    let cancelled = false;
    api("GET /api/settings/admin-theme")
      .then((res) => {
        if (!cancelled && isAdminThemeId(res.themeId)) {
          setThemeId(res.themeId);
          applyAdminTheme(res.themeId);
        }
      })
      .catch(() => {
        // Keep local theme silently if endpoint is unavailable or restricted.
      });
    return () => {
      cancelled = true;
    };
  }, [authenticated]);

  const setTheme = useCallback(
    async (next: AdminThemeId) => {
      if (!isAdminThemeId(next)) return;
      setThemeId(next);
      applyAdminTheme(next);
      if (!authenticated || !persistRemote) return;
      setSaving(true);
      try {
        const res = await api("PUT /api/settings/admin-theme", { body: { themeId: next } });
        if (isAdminThemeId(res.themeId)) {
          setThemeId(res.themeId);
          applyAdminTheme(res.themeId);
        }
      } catch (error) {
        if (!isCode(error, "FORBIDDEN") && !isCode(error, "UNAUTHORIZED")) {
          toast(`Theme applied locally (${errorMessage(error)})`, "warn");
        }
      } finally {
        setSaving(false);
      }
    },
    [authenticated, persistRemote],
  );

  const value = useMemo<AdminThemeContextValue>(
    () => ({
      themeId,
      theme: ADMIN_THEMES[themeId] ?? ADMIN_THEMES[DEFAULT_ADMIN_THEME],
      saving,
      setTheme,
    }),
    [themeId, saving, setTheme],
  );

  return <AdminThemeContext.Provider value={value}>{children}</AdminThemeContext.Provider>;
}

export function useAdminTheme(): AdminThemeContextValue {
  const ctx = useContext(AdminThemeContext);
  if (!ctx) {
    return {
      themeId: DEFAULT_ADMIN_THEME,
      theme: ADMIN_THEMES[DEFAULT_ADMIN_THEME],
      saving: false,
      setTheme: async () => {},
    };
  }
  return ctx;
}
