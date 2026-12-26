/** v2.2 settings: languages, custom admin themes (APCA-gated), sidebar order, and urgent-only alerts. */
import type { Hono } from "hono";
import {
  apcaContrast, customAdminThemeInputSchema, CUSTOM_THEME_CONTRAST_PAIRS, CUSTOM_THEME_PREFIX, DEFAULT_I18N_CONFIG, DEFAULT_SIDEBAR_PREFS,
  siteI18nConfigSchema, sidebarPrefsSchema,
  type CustomAdminThemeInput, type CustomThemeContrast, type SidebarPrefs, type SiteI18nConfig, type UrgentAlert,
} from "@sektor/core";
import { bumpVersion, now, parse, rows } from "./db";
import { ApiException, notFound, readBody, reply, type AppEnv } from "./http";
import { getCustomTheme, toCustomTheme } from "./settings";
import { stockHealth } from "../sectors/stock-manager/store";
import { invalidateBriefCache, listInstalledSectors } from "./sectors";
import { OPEN_PACKETS_SQL } from "./telemetry";

export async function getI18nConfig(env: Env): Promise<SiteI18nConfig> {
  const row = await env.DB.prepare("SELECT config FROM sektor_i18n_config WHERE id = 'site'").first<{ config: string }>().catch(() => null);
  if (!row) return DEFAULT_I18N_CONFIG;
  const parsed = siteI18nConfigSchema.safeParse(parse(row.config));
  return parsed.success ? parsed.data : DEFAULT_I18N_CONFIG;
}

/** APCA check for a custom theme; saving is refused while any pair fails. */
export function checkCustomTheme(input: Pick<CustomAdminThemeInput, "tokens">): CustomThemeContrast[] {
  return CUSTOM_THEME_CONTRAST_PAIRS.map((pair) => {
    const lc = Math.round(Math.abs(apcaContrast(input.tokens[pair.fg], input.tokens[pair.bg])) * 10) / 10;
    return { id: pair.id, label: pair.label, lc, required: pair.required, pass: lc >= pair.required };
  });
}

interface UserPrefsKey { id: string }
const prefsKey = (principal: { kind: string; id: string }): UserPrefsKey => ({ id: principal.kind === "user" ? `user:${principal.id}` : "site" });

/**
 * Urgent issues only: low or zero stock, a broken installed Sector, an open HTTP 500 cluster, or a lead left
 * unanswered for more than 24 hours. Passive counts never appear here.
 */
export async function urgentAlerts(env: Env, codeSectorSlugs: ReadonlySet<string>): Promise<UrgentAlert[]> {
  const installed = await listInstalledSectors(env);
  const enabled = new Map(installed.filter((sector) => sector.enabled).map((sector) => [sector.slug, sector]));
  const alerts: UrgentAlert[] = [];
  if (enabled.has("stock-manager")) {
    const { low } = await stockHealth(env);
    for (const item of low.slice(0, 20)) {
      const out = item.available <= 0;
      alerts.push({
        id: `stock:${item.sku}`, kind: out ? "stock_out" : "stock_low", navId: "sector/stock-manager", severity: out ? "critical" : "high",
        title: out ? `${item.sku} is out of stock` : `${item.sku} is running low`, detail: `${item.name}: ${Math.max(0, item.available)} available.`, href: `/admin/sector/stock-manager?sku=${encodeURIComponent(item.sku)}`,
      });
    }
  }
  for (const sector of installed) {
    if (sector.tier === "code" && !codeSectorSlugs.has(sector.slug)) {
      alerts.push({ id: `sector:${sector.slug}`, kind: "sector_broken", navId: `sector/${sector.slug}`, severity: "critical", title: `${sector.manifest.name} is not running`, detail: "Its code is missing from this deployment. Redeploy or uninstall it.", href: `/admin/sector/${sector.slug}` });
    }
  }
  const packets = rows<{ id: string; kind: string; path: string; title: string; count: number }>(await env.DB.prepare(OPEN_PACKETS_SQL).all());
  for (const packet of packets.filter((entry) => entry.kind === "http_500").slice(0, 5)) {
    alerts.push({ id: `packet:${packet.id}`, kind: "http_500", navId: "dashboard", severity: "critical", title: `Server error on ${packet.path}`, detail: `${packet.count} failures: ${packet.title}`, href: "/admin/agent/history/sentinel" });
  }
  if (enabled.has("lead-forms")) {
    const stale = await env.DB.prepare(`SELECT COUNT(*) AS n FROM sektor_module_records WHERE module_slug = 'lead-forms' AND json_extract(data, '$.leadStatus') = 'new' AND updated_at < ?1`)
      .bind(new Date(Date.now() - 86_400_000).toISOString()).first<{ n: number }>();
    if (stale?.n) alerts.push({ id: "leads:stale", kind: "lead_unaddressed", navId: "sector/lead-forms", severity: "high", title: `${stale.n} lead${stale.n === 1 ? "" : "s"} waiting over 24 h`, detail: "Reply or archive them in the inbox.", href: "/admin/sector/lead-forms" });
  }
  return alerts;
}

export function registerPreferences(app: Hono<AppEnv>, codeSectorSlugs: ReadonlySet<string>): void {
  app.get("/api/settings/i18n", async (c) => reply(c, "GET /api/settings/i18n", await getI18nConfig(c.env)));

  app.put("/api/settings/i18n", async (c) => {
    const body = await readBody(c, siteI18nConfigSchema, 8192);
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO sektor_i18n_config (id, config, updated_at) VALUES ('site', ?1, ?2) ON CONFLICT (id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at").bind(JSON.stringify(body), now()),
      bumpVersion(c.env),
    ]);
    await invalidateBriefCache(c.env);
    c.set("audit", { action: "i18n.update", target: "i18n", keys: { enabled: body.enabled, locales: body.locales.map((locale) => locale.code) } });
    return reply(c, "PUT /api/settings/i18n", body);
  });

  app.get("/api/settings/custom-themes", async (c) => {
    const result = await c.env.DB.prepare("SELECT * FROM sektor_custom_themes ORDER BY created_at").all();
    return reply(c, "GET /api/settings/custom-themes", rows<Parameters<typeof toCustomTheme>[0]>(result).map(toCustomTheme));
  });

  const saveTheme = async (env: Env, body: CustomAdminThemeInput, create: boolean) => {
    const failing = checkCustomTheme(body).filter((pair) => !pair.pass);
    if (failing.length) {
      throw new ApiException("BAD_REQUEST", `Contrast too low: ${failing.map((pair) => `${pair.label} Lc ${pair.lc} (needs ${pair.required})`).join("; ")}.`, { contrast: failing });
    }
    const existing = await getCustomTheme(env, body.id);
    if (create && existing) throw new ApiException("CONFLICT", `A custom theme called "${body.id}" already exists.`);
    if (!create && !existing) throw notFound("The custom theme");
    const at = now();
    await env.DB.prepare(`INSERT INTO sektor_custom_themes (id, name, mode, tokens, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
      ON CONFLICT (id) DO UPDATE SET name = excluded.name, mode = excluded.mode, tokens = excluded.tokens, updated_at = excluded.updated_at`).bind(body.id, body.name, body.mode, JSON.stringify(body.tokens), at).run();
    return (await getCustomTheme(env, body.id))!;
  };

  app.post("/api/settings/custom-themes", async (c) => {
    const body = await readBody(c, customAdminThemeInputSchema, 4096);
    const theme = await saveTheme(c.env, body, true);
    c.set("audit", { action: "custom_theme.create", target: `theme:${body.id}` });
    return reply(c, "POST /api/settings/custom-themes", theme, 201);
  });

  app.put("/api/settings/custom-themes/:id", async (c) => {
    const body = await readBody(c, customAdminThemeInputSchema, 4096);
    if (body.id !== c.req.param("id")) throw new ApiException("BAD_REQUEST", "The theme id cannot change.");
    const theme = await saveTheme(c.env, body, false);
    c.set("audit", { action: "custom_theme.update", target: `theme:${body.id}` });
    return reply(c, "PUT /api/settings/custom-themes/:id", theme);
  });

  app.delete("/api/settings/custom-themes/:id", async (c) => {
    const id = c.req.param("id");
    const result = await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM sektor_custom_themes WHERE id = ?1").bind(id),
      // If the deleted theme was active, fall back to the default built-in.
      c.env.DB.prepare("UPDATE sektor_admin_prefs SET theme_id = 'obsidian-ember', updated_at = ?2 WHERE theme_id = ?1").bind(`${CUSTOM_THEME_PREFIX}${id}`, now()),
    ]);
    if (!result[0]?.meta.changes) throw notFound("The custom theme");
    c.set("audit", { action: "custom_theme.delete", target: `theme:${id}` });
    return reply(c, "DELETE /api/settings/custom-themes/:id", { deleted: true });
  });

  app.get("/api/settings/sidebar", async (c) => {
    const { id } = prefsKey(c.get("principal"));
    const row = await c.env.DB.prepare("SELECT prefs FROM sektor_sidebar_prefs WHERE id = ?1").bind(id).first<{ prefs: string }>();
    const parsed = row ? sidebarPrefsSchema.safeParse(parse(row.prefs)) : null;
    return reply(c, "GET /api/settings/sidebar", parsed?.success ? parsed.data : DEFAULT_SIDEBAR_PREFS);
  });

  app.put("/api/settings/sidebar", async (c) => {
    const body: SidebarPrefs = await readBody(c, sidebarPrefsSchema, 8192);
    const { id } = prefsKey(c.get("principal"));
    await c.env.DB.prepare("INSERT INTO sektor_sidebar_prefs (id, prefs, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (id) DO UPDATE SET prefs = excluded.prefs, updated_at = excluded.updated_at")
      .bind(id, JSON.stringify(body), now()).run();
    c.set("audit", { action: "sidebar.update", target: "sidebar" });
    return reply(c, "PUT /api/settings/sidebar", body);
  });

  app.get("/api/alerts/urgent", async (c) => {
    // One light call for the Shell's 60 s poll: urgent badges plus the open-alert count and site name.
    const [alerts, meta] = await Promise.all([
      urgentAlerts(c.env, codeSectorSlugs),
      c.env.DB.prepare(`SELECT (SELECT COUNT(*) FROM (SELECT 1 FROM sektor_repair_packets WHERE status = 'open' AND count >= (SELECT COALESCE(json_extract(value, '$.alertThreshold'), 1) FROM sektor_meta WHERE key = 'sentinel_config') LIMIT 50)) AS alertCount,
        (SELECT json_extract(manifest, '$.site.name') FROM sektor_schemas WHERE id = 'site') AS siteName`).first<{ alertCount: number; siteName: string | null }>(),
    ]);
    const byNav: Record<string, number> = {};
    for (const alert of alerts) byNav[alert.navId] = (byNav[alert.navId] ?? 0) + 1;
    return reply(c, "GET /api/alerts/urgent", { total: alerts.length, byNav, alerts, alertCount: meta?.alertCount ?? 0, siteName: meta?.siteName ?? "" });
  });
}
