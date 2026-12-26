/** Dashboard and agent overviews, built from one batch of reads. */
import type { Hono } from "hono";
import {
  BRIEF_TOKEN_BUDGET, checkTheme, compileBrief, estimateTokens, MCP_TOOLS, MEDIA_LIMITS,
  type AgentsOverview, type DashboardOverview, type DayPoint, type Kpi, type ModuleManifest, type PageContent,
} from "@sektor/core";
import { loadContext, parse, rows, type SiteContext } from "./db";
import { reply, type AppEnv } from "./http";
import { getToolDefinitions, toolListTokens } from "./mcp-tools";
import { listModules, MODULES_SQL, toModule } from "./modules";
import { listPages } from "./pages";
import { listInstalledSectors } from "./sectors";
import { SAMPLE_PREFIX } from "./seed";
import { OPEN_PACKETS_SQL, toPacket } from "./telemetry";
import { stockHealth } from "../sectors/stock-manager/store";
import { getI18nConfig } from "./preferences";

const DAY = 86_400_000;
const WINDOW = 14;

const lastDays = (): string[] => Array.from({ length: WINDOW }, (_, i) => new Date(Date.now() - (WINDOW - 1 - i) * DAY).toISOString().slice(0, 10));

interface TelemetryRow { day: string; kind: string; key: string; count: number; samples: string; tokens: number; sample: number }
const TELEMETRY_SQL = "SELECT * FROM sektor_telemetry_events WHERE day >= ?1 AND kind IN ('pageview', 'mcp')";

function percentile(values: number[], share: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)] ?? 0;
}

const samplesOf = (events: TelemetryRow[]) => events.flatMap((row) => parse<number[]>(row.samples));
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function buildSeries(events: TelemetryRow[], days: string[]): DayPoint[] {
  return days.map((day) => {
    const views = events.filter((row) => row.day === day && row.kind === "pageview");
    const calls = events.filter((row) => row.day === day && row.kind === "mcp");
    const samples = samplesOf(views);
    return {
      day, views: sum(views.map((row) => row.count)), p50: percentile(samples, 0.5), p95: percentile(samples, 0.95),
      mcpCalls: sum(calls.map((row) => row.count)), tokensSaved: sum(calls.map((row) => row.tokens)),
    };
  });
}

function deltaPct(current: number, previous: number): number {
  if (previous === 0) return current === 0 ? 0 : 100;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** Running total at the end of each day. */
function growth(dates: string[], days: string[]): Kpi {
  const spark = days.map((day) => dates.filter((date) => date.slice(0, 10) <= day).length);
  return { value: dates.length, deltaPct: deltaPct(dates.length, spark[WINDOW - 8] ?? 0), spark };
}

const average = (values: number[]) => {
  const present = values.filter((value) => value > 0);
  return present.length ? Math.round(sum(present) / present.length) : 0;
};

/**
 * Models the same edit two ways. Sektor: five tool definitions, the brief, one section read, one small patch and
 * one check. The comparison: 26 tool definitions at 100 tokens each, then the whole document read and sent back.
 */
const NAIVE_TOOL_LIST = 26 * 100;
function compareTasks(pages: { slug: string; content: PageContent }[]): DashboardOverview["tokenComparison"] {
  const size = (value: unknown) => estimateTokens(JSON.stringify(value) ?? "");
  return pages.flatMap(({ slug, content }) => {
    const section = content.sections[0];
    if (!section) return [];
    const task = `Edit ${slug} ${section.type}`;
    const document = size(content);
    return [{ task, sektor: toolListTokens() + BRIEF_TOKEN_BUDGET + size(section) + 90 + 120, naive: NAIVE_TOOL_LIST + document * 2 }];
  }).slice(0, 3);
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  "admin_theme.update": "Updated admin theme",
  "versions.backup.create": "Created R2 backup",
  "versions.config": "Updated updater settings",
  "versions.config.update": "Updated updater settings",
  "versions.upgrade": "Started core upgrade",
  "versions.upgrade.start": "Started core upgrade",
  "versions.revert": "Reverted site from backup",
  "sector.install": "Installed a Sector",
  "sector.patch": "Updated Sector settings",
  "sector.update": "Updated Sector settings",
  "sector.uninstall": "Uninstalled a Sector",
  "sector.purge": "Purged a Sector",
  "lead_forms.status": "Updated lead status",
  "page.create": "Created a page",
  "page.save": "Saved page draft",
  "page.publish": "Published a page",
  "page.delete": "Deleted a page",
  "page.restore": "Restored page revision",
  "theme.update": "Updated site theme",
  "facts.update": "Updated site facts",
  "token.create": "Created API token",
  "token.revoke": "Revoked API token",
  "user.create": "Added team member",
  "user.password": "Reset member password",
  "user.delete": "Removed team member",
  "module.create": "Created a module",
  "module.update": "Updated module settings",
  "module.delete": "Deleted a module",
  "module.reorder": "Reordered sidebar modules",
  "record.create": "Created a record",
  "record.save": "Updated a record",
  "record.delete": "Deleted a record",
  "schema.sync": "Synced site schema",
  "snapshot.rollback": "Rolled back agent edit",
  "branch.create": "Created content branch",
  "branch.merge": "Merged content branch",
  "branch.discard": "Discarded content branch",
  "cms_patch": "Applied MCP patch",
  "cms_memory.update_fact": "Updated fact via MCP",
  "cms_memory.flight_rollback": "Rolled back via MCP",
  "cms_memory.write_decision": "Recorded decision via MCP",
};

function formatAuditAction(action: string): string {
  const mapped = AUDIT_ACTION_LABELS[action];
  if (mapped) return mapped;
  if (/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/i.test(action) || /^[a-z0-9]+_[a-z0-9_]+$/i.test(action)) {
    const words = action.replace(/[._]+/g, " ").trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
  }
  return action;
}

async function dashboardOverview(env: Env): Promise<DashboardOverview> {
  const days = lastDays();
  const [telemetry, modules, pages, media, posts, packets, audit, samples] = await env.DB.batch([
    env.DB.prepare(TELEMETRY_SQL).bind(days[0]),
    env.DB.prepare(MODULES_SQL),
    env.DB.prepare(`SELECT slug, title, seo, draft_sections, launch_score, (SELECT MIN(created_at) FROM sektor_page_revisions r WHERE r.slug = p.slug) AS created FROM sektor_pages p`),
    env.DB.prepare("SELECT created_at, bytes FROM sektor_media"),
    env.DB.prepare("SELECT COUNT(*) AS total FROM sektor_blog_posts"),
    env.DB.prepare(OPEN_PACKETS_SQL),
    env.DB.prepare(`SELECT a.id, a.action, a.target, a.at, COALESCE(u.name, t.name, 'Former member') AS actor FROM sektor_audit_log a
      LEFT JOIN sektor_users u ON u.id = a.actor_id LEFT JOIN sektor_api_tokens t ON t.id = a.actor_id ORDER BY a.at DESC LIMIT 8`),
    env.DB.prepare("SELECT id, label AS action, target, author AS actor, created_at AS at FROM sektor_snapshots WHERE sample = 1 ORDER BY created_at DESC LIMIT 8"),
  ]);
  const ctx = await loadContext(env);
  const events = rows<TelemetryRow>(telemetry);
  const series = buildSeries(events, days);
  const pageRows = rows<{ slug: string; title: string; seo: string; draft_sections: string; launch_score: number; created: string | null }>(pages);
  const files = rows<{ created_at: string; bytes: number }>(media);
  const alerts = rows<Parameters<typeof toPacket>[0]>(packets).map(toPacket);
  const contrast = checkTheme(ctx.theme.tokens);
  const recent = rows<DashboardOverview["recent"][number]>(audit).map((entry) => ({
    ...entry,
    action: formatAuditAction(entry.action),
  }));
  const custom = rows<Parameters<typeof toModule>[0]>(modules).map(toModule).filter((module) => !module.builtIn);
  const week = (pick: (point: DayPoint) => number, combine: (values: number[]) => number) =>
    deltaPct(combine(series.slice(-7).map(pick)), combine(series.slice(0, 7).map(pick)));
  const p95 = series.map((point) => point.p95);
  const score = pageRows.length ? sum(pageRows.map((row) => row.launch_score)) / pageRows.length : 0;
  return {
    siteName: ctx.manifest.site.name,
    healthScore: Math.max(0, Math.round(score) - Math.min(60, alerts.length * 10)),
    apcaPassRate: Math.round((contrast.filter((pair) => pair.pass).length / contrast.length) * 100),
    kpis: {
      pages: growth(pageRows.map((row) => row.created ?? ""), days),
      media: { ...growth(files.map((file) => file.created_at), days), bytes: sum(files.map((file) => file.bytes)), quotaBytes: MEDIA_LIMITS.freeQuotaBytes },
      latencyP95: { value: average(p95.slice(-7)), deltaPct: week((point) => point.p95, average), spark: p95 },
      tokenSavings: { value: sum(series.map((point) => point.tokensSaved)), deltaPct: week((point) => point.tokensSaved, sum), spark: series.map((point) => point.tokensSaved) },
    },
    series,
    tokenComparison: compareTasks(pageRows.map((row) => ({ slug: row.slug, content: { title: row.title, seo: parse(row.seo), sections: parse(row.draft_sections) } }))),
    footprint: [
      { slug: "pages", label: "Pages", count: pageRows.length },
      { slug: "blog", label: "Blog posts", count: rows<{ total: number }>(posts)[0]?.total ?? 0 },
      { slug: "media", label: "Media files", count: files.length },
      ...custom.map((module) => ({ slug: module.slug, label: module.label, count: module.recordCount })),
    ],
    alerts,
    // A new site has little history of its own, so sample edits fill the list until it does.
    recent: [...recent, ...rows<DashboardOverview["recent"][number]>(samples)].slice(0, 8),
    sampleData: events.some((row) => row.sample === 1),
  };
}

/* ---------------------------- brief ---------------------------- */

/** The L0 brief. The KV key holds the content version, so an edit makes the old entry unreachable at once. */
export async function siteBrief(env: Env, ctx: SiteContext, refresh = false): Promise<string> {
  const key = `sektor:brief:${ctx.version}`;
  if (!refresh) {
    const cached = await env.KV.get(key).catch(() => null);
    if (cached) return cached;
  }
  const [pages, modules, installedSectors, counts] = await Promise.all([
    listPages(env), listModules(env), listInstalledSectors(env, false),
    env.DB.prepare(`SELECT (SELECT COUNT(*) FROM sektor_blog_posts) AS posts, (SELECT COUNT(*) FROM sektor_media) AS media,
      (SELECT json_group_array(slug) FROM sektor_branches WHERE status = 'open') AS branches`).first<{ posts: number; media: number; branches: string }>(),
  ]);
  const activeSectors = installedSectors.filter((sector) => sector.enabled);
  // v2.2: stock health and languages go before the Sector list, which trims itself to the remaining budget.
  const extras: string[] = [];
  if (activeSectors.some((sector) => sector.slug === "stock-manager")) {
    const { total, low } = await stockHealth(env);
    extras.push(`Stock: ${total} SKUs, ${low.length} low${low.length ? ` (${low.slice(0, 3).map((item) => item.sku).join(", ")})` : ""}; cms_read stock, cms_patch stock_adjust`);
  }
  const i18n = await getI18nConfig(env);
  if (i18n.enabled && i18n.locales.length > 1) extras.push(`Locales: ${i18n.locales.map((locale) => locale.code).join(",")} default ${i18n.defaultLocale}; localized text is {"$i18n":{"<code>":"..."}}`);
  let brief = compileBrief({
    name: ctx.manifest.site.name, tagline: ctx.manifest.site.tagline, pages, sectionTypes: ctx.manifest.sections.map((section) => section.type), facts: ctx.factMap,
    // Sector modules get their own compact line below, so they are not repeated as custom modules.
    modules: modules.filter((module) => !installedSectors.some((sector) => sector.slug === module.slug)) satisfies ModuleManifest[], posts: counts?.posts ?? 0, media: counts?.media ?? 0, themeRev: ctx.theme.rev, openBranches: parse(counts?.branches ?? "[]"),
    // Keep room for the stock, locale and Sector lines so they are never the ones dropped.
    reserve: estimateTokens(extras.join("\n")) + (activeSectors.length ? 60 : 0),
  });
  for (const line of extras) if (estimateTokens(`${brief}\n${line}`) <= BRIEF_TOKEN_BUDGET) brief += `\n${line}`;
  if (activeSectors.length > 0) {
    const parts = activeSectors.map((sector) => `${sector.slug}(${sector.tier === "code" ? "code" : "rt"},${sector.recordCount})`);
    const fullLine = `\nSectors: ${parts.join(", ")}`;
    if (estimateTokens(brief + fullLine) <= BRIEF_TOKEN_BUDGET) {
      brief += fullLine;
    } else {
      // Trim to guarantee L0 strictly stays <= BRIEF_TOKEN_BUDGET (380 tokens).
      const fitted: string[] = [];
      for (const part of parts) {
        const candidate = `\nSectors: ${[...fitted, part].join(", ")}`;
        if (estimateTokens(brief + candidate) > BRIEF_TOKEN_BUDGET) break;
        fitted.push(part);
      }
      if (fitted.length > 0) {
        const suffix = fitted.length < parts.length ? `, +${parts.length - fitted.length}` : "";
        const line = `\nSectors: ${fitted.join(", ")}${suffix}`;
        if (estimateTokens(brief + line) <= BRIEF_TOKEN_BUDGET) brief += line;
      }
    }
  }
  // Free accounts get 1,000 KV writes a day. Losing one only means compiling the brief again.
  await env.KV.put(key, brief, { expirationTtl: 86_400 }).catch((error: unknown) => console.warn("brief cache", error));
  return brief;
}

async function agentsOverview(env: Env, origin: string): Promise<AgentsOverview> {
  const days = lastDays();
  const [telemetry, snapshots, branches] = await env.DB.batch([
    env.DB.prepare(TELEMETRY_SQL).bind(days[0]),
    env.DB.prepare("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS commits, SUM(tokens_saved) AS tokens, MAX(sample) AS sample FROM sektor_snapshots WHERE created_at >= ?1 GROUP BY 1").bind(days[0]),
    env.DB.prepare("SELECT COUNT(*) AS total FROM sektor_branches WHERE status = 'open'"),
  ]);
  const brief = await siteBrief(env, await loadContext(env));
  const events = rows<TelemetryRow>(telemetry);
  const calls = events.filter((row) => row.kind === "mcp");
  const commits = rows<{ day: string; commits: number; tokens: number; sample: number }>(snapshots);
  return {
    briefTokens: estimateTokens(brief), briefBudget: BRIEF_TOKEN_BUDGET, briefPreview: brief,
    tools: MCP_TOOLS.map((name) => ({
      name, description: getToolDefinitions().find((tool) => tool.name === name)?.description ?? "",
      calls14d: sum(calls.filter((row) => row.key === name || row.key === SAMPLE_PREFIX + name).map((row) => row.count)),
    })),
    latencySpark: days.map((day) => percentile(samplesOf(calls.filter((row) => row.day === day)), 0.5)),
    activeBranches: rows<{ total: number }>(branches)[0]?.total ?? 0,
    commits: days.map((day) => {
      const row = commits.find((entry) => entry.day === day);
      return { day, commits: row?.commits ?? 0, tokensSaved: row?.tokens ?? 0 };
    }),
    mcpUrl: `${origin}/mcp`,
    sampleData: events.some((row) => row.sample === 1) || commits.some((row) => row.sample === 1),
  };
}

export function registerDashboard(app: Hono<AppEnv>): void {
  app.get("/api/dashboard/overview", async (c) => reply(c, "GET /api/dashboard/overview", await dashboardOverview(c.env)));
  app.get("/api/agents/overview", async (c) => reply(c, "GET /api/agents/overview", await agentsOverview(c.env, new URL(c.req.url).origin)));
}
