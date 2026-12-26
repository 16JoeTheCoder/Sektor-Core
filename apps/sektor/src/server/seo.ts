/**
 * SEO configuration, audits and auto-config. Public: /robots.txt and /sitemap.xml. Admin: /api/seo/*.
 * Fixes write page drafts through the normal pages API (same _rev locks, same revisions), and publish only when asked.
 */
import type { Hono } from "hono";
import {
  resolveLocalizedProps, resolveText, seoConfigSchema,
  type SeoAudit, type SeoConfig, type SeoIssue, type SeoPageAudit,
} from "@sektor/core";
import { z } from "zod";
import { PLUGINS } from "../components/sektor-blocks/plugins";
import { loadContext, now, rows, type PageRow, type PostRow } from "./db";
import { ApiException, readBody, reply, type AppContext, type AppEnv } from "./http";
import { draftOf } from "./pages";

const DEFAULTS = seoConfigSchema.parse({});

export async function loadSeoConfig(env: Env): Promise<SeoConfig> {
  const row = await env.DB.prepare("SELECT config FROM sektor_seo_config WHERE id = 'site'").first<{ config: string }>().catch(() => null);
  if (!row) return DEFAULTS;
  const parsed = seoConfigSchema.safeParse(JSON.parse(row.config));
  return parsed.success ? parsed.data : DEFAULTS;
}
async function saveSeoConfig(env: Env, config: SeoConfig): Promise<SeoConfig> {
  const clean = seoConfigSchema.parse(config);
  await env.DB.prepare("INSERT INTO sektor_seo_config (id, config, updated_at) VALUES ('site', ?1, ?2) ON CONFLICT (id) DO UPDATE SET config = excluded.config, updated_at = excluded.updated_at").bind(JSON.stringify(clean), now()).run();
  return clean;
}

const pathOf = (slug: string) => (slug === "home" ? "/" : `/${slug}`);
const clip = (text: string, max: number) => {
  const flat = text.replace(/[#*_`>[\]()]|\{\{[^}]*\}\}/g, "").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).replace(/[,.;:\s]+$/, "")}…`;
};
/** First readable sentence-ish text in a page's sections. */
function firstText(sections: { props: Record<string, unknown> }[]): string {
  for (const section of sections) for (const key of ["subtitle", "lede", "intro", "body", "description", "note"]) {
    const value = section.props[key];
    if (typeof value === "string" && value.trim().length > 30) return value;
  }
  return "";
}
function hasHeading(sections: { type: string; props: Record<string, unknown> }[]): boolean {
  const first = sections[0];
  return Boolean(first && ["headline", "title"].some((key) => typeof first.props[key] === "string" && String(first.props[key]).trim()));
}
function missingAlts(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) node.forEach((item) => missingAlts(item, out));
  else if (node && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (typeof record.url === "string" && record.url && "alt" in record && !String(record.alt ?? "").trim()) out.push(record.url);
    Object.values(record).forEach((value) => missingAlts(value, out));
  }
  return out;
}

interface Ctx { siteName: string; tagline: string; config: SeoConfig; factMap: Record<string, unknown> }

function auditPage(row: PageRow, ctx: Ctx, seen: Map<string, number>): SeoPageAudit {
  const content = resolveLocalizedProps(draftOf(row), "en", "en");
  const resolve = (value: string) => resolveText(value, ctx.factMap as never);
  const title = resolve(content.title);
  const seoTitle = resolve(content.seo.title ?? "");
  const description = resolve(content.seo.description ?? "");
  const issues: SeoIssue[] = [];
  const plain = `${title} | ${ctx.siteName}`.replace(new RegExp(`^${ctx.siteName} \\| ${ctx.siteName}$`), ctx.siteName);
  const clause = ctx.tagline.split(/[.!?]/)[0]?.trim() ?? "";
  // Short titles read thin in results, so borrow the first clause of the tagline.
  const suggestTitle = clip(plain.length < 30 && clause ? `${title}: ${clause} | ${ctx.siteName}` : plain, 60);
  const text = resolve(firstText(content.sections as never));
  const suggestDesc = clip(text.length >= 70 ? text : `${text} ${ctx.tagline}`.trim() || ctx.config.defaultDescription, 158);
  if (!seoTitle) issues.push({ id: "title-missing", severity: "error", message: "No search title.", fix: { field: "title", value: suggestTitle } });
  else if (seoTitle.length < 20) issues.push({ id: "title-short", severity: "warn", message: `Search title is ${seoTitle.length} characters; 30–60 reads best.`, fix: { field: "title", value: suggestTitle } });
  else if (seoTitle.length > 62) issues.push({ id: "title-long", severity: "warn", message: `Search title is ${seoTitle.length} characters; Google cuts at about 60.`, fix: { field: "title", value: clip(seoTitle, 60) } });
  if ((seen.get(`t:${seoTitle}`) ?? 0) > 1) issues.push({ id: "title-duplicate", severity: "warn", message: "Another page uses the same search title.", fix: { field: "title", value: suggestTitle } });
  if (!description) issues.push({ id: "description-missing", severity: "error", message: "No meta description.", ...(suggestDesc ? { fix: { field: "description" as const, value: suggestDesc } } : {}) });
  else if (description.length < 70) issues.push({ id: "description-short", severity: "warn", message: `Description is ${description.length} characters; 70–160 reads best.`, ...(suggestDesc.length > description.length ? { fix: { field: "description" as const, value: suggestDesc } } : {}) });
  else if (description.length > 165) issues.push({ id: "description-long", severity: "warn", message: `Description is ${description.length} characters; it gets cut after about 160.`, fix: { field: "description", value: clip(description, 158) } });
  if ((seen.get(`d:${description}`) ?? 0) > 1) issues.push({ id: "description-duplicate", severity: "info", message: "Another page uses the same description." });
  if (row.status === "published" && content.seo.noindex) issues.push({ id: "noindex", severity: "warn", message: "Published but hidden from search (noindex).", fix: { field: "noindex", value: false } });
  if (!hasHeading(content.sections as never)) issues.push({ id: "no-heading", severity: "warn", message: "The first section has no headline, so the page has no clear main heading." });
  if (!content.seo.ogImage && !ctx.config.defaultOgImage) issues.push({ id: "og-image", severity: "info", message: "No share image (page or site default)." });
  const alts = missingAlts(content.sections);
  if (alts.length) issues.push({ id: "alt-missing", severity: "warn", message: `${alts.length} image${alts.length === 1 ? "" : "s"} without alt text.` });
  const penalty = issues.reduce((sum, issue) => sum + (issue.severity === "error" ? 25 : issue.severity === "warn" ? 10 : 3), 0);
  return { slug: row.slug, path: pathOf(row.slug), title, seoTitle, description, score: Math.max(0, 100 - penalty), issues };
}

async function auditSite(env: Env): Promise<SeoAudit> {
  const [config, context, pageRows] = await Promise.all([
    loadSeoConfig(env), loadContext(env),
    env.DB.prepare("SELECT * FROM sektor_pages ORDER BY sort_order, slug").all<PageRow>().then(rows<PageRow>),
  ]);
  const siteName = resolveText(String(context.factMap.site_name ?? context.manifest.site.name), context.factMap);
  const tagline = resolveText(String(context.factMap.site_tagline ?? context.manifest.site.tagline), context.factMap);
  const ctx: Ctx = { siteName, tagline, config, factMap: context.factMap };
  const seen = new Map<string, number>();
  for (const row of pageRows) {
    const seo = draftOf(row).seo;
    for (const key of [`t:${seo.title ?? ""}`, `d:${seo.description ?? ""}`]) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const pages = pageRows.map((row) => auditPage(row, ctx, seen));
  const site: SeoIssue[] = [];
  if (!config.robots.indexSite) site.push({ id: "site-noindex", severity: "error", message: "robots.txt blocks the whole site from search engines." });
  if (!config.sitemap.enabled) site.push({ id: "sitemap-off", severity: "warn", message: "The sitemap is turned off." });
  if (!config.organization.name) site.push({ id: "org-missing", severity: "warn", message: "No organization name for structured data (Google knowledge panel)." });
  if (!config.defaultOgImage) site.push({ id: "og-default", severity: "info", message: "No default share image for social previews." });
  if (!config.autoConfiguredAt && !config.defaultDescription) site.push({ id: "not-configured", severity: "info", message: "SEO has not been set up yet. Auto-configure fills sensible defaults." });
  const sitePenalty = site.reduce((sum, issue) => sum + (issue.severity === "error" ? 30 : issue.severity === "warn" ? 8 : 2), 0);
  const avg = pages.length ? pages.reduce((sum, page) => sum + page.score, 0) / pages.length : 100;
  return { score: Math.max(0, Math.round(avg - sitePenalty)), checkedAt: now(), site, pages };
}

/** Applies the fixes the audit suggests to a page draft through the pages API, and publishes when asked. */
async function fixPage(app: Hono<AppEnv>, c: AppContext, slug: string, page: SeoPageAudit, issueIds: string[] | undefined, publish: boolean): Promise<boolean> {
  const fixes = page.issues.filter((issue) => issue.fix && (!issueIds || issueIds.includes(issue.id)));
  if (!fixes.length) return false;
  const headers = { Cookie: c.req.header("Cookie") ?? "", Authorization: c.req.header("Authorization") ?? "", Origin: new URL(c.req.url).origin, "Content-Type": "application/json" };
  const origin = new URL(c.req.url).origin;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, c.env, c.executionCtx);
    const json = (await res.json()) as { ok: boolean; data?: unknown; error?: { message: string } };
    if (!json.ok) throw new ApiException("CONFLICT", json.error?.message ?? `${path} failed`);
    return json.data as Record<string, unknown>;
  };
  const current = await call("GET", `/api/pages/${encodeURIComponent(slug)}`);
  const seo = { ...(current.seo as Record<string, unknown>) };
  for (const issue of fixes) seo[issue.fix!.field] = issue.fix!.value;
  const saved = await call("PUT", `/api/pages/${encodeURIComponent(slug)}`, { _rev: current._rev, seo });
  if (publish) await call("POST", `/api/pages/${encodeURIComponent(slug)}/publish`, { _rev: saved._rev });
  return true;
}

export function registerPublicSeo(app: Hono<AppEnv>): void {
  const text = { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=600" };
  app.get("/robots.txt", async (c) => {
    const config = await loadSeoConfig(c.env);
    const origin = new URL(c.req.url).origin;
    const lines = ["User-agent: *", config.robots.indexSite ? config.robots.disallow.map((path) => `Disallow: ${path}`).join("\n") || "Allow: /" : "Disallow: /"];
    if (config.robots.aiCrawlers === "block") for (const bot of ["GPTBot", "ClaudeBot", "CCBot", "Google-Extended", "PerplexityBot"]) lines.push("", `User-agent: ${bot}`, "Disallow: /");
    if (config.sitemap.enabled && config.robots.indexSite) lines.push("", `Sitemap: ${origin}/sitemap.xml`);
    return c.body(`${lines.join("\n")}\n`, 200, text);
  });
  app.get("/sitemap.xml", async (c) => {
    const config = await loadSeoConfig(c.env);
    if (!config.sitemap.enabled) throw new ApiException("NOT_FOUND", "The sitemap is turned off.");
    const origin = new URL(c.req.url).origin;
    const [pages, posts] = await Promise.all([
      c.env.DB.prepare("SELECT slug, live_seo, updated_at FROM sektor_pages WHERE status = 'published' ORDER BY sort_order").all<Pick<PageRow, "slug" | "live_seo" | "updated_at">>().then(rows<Pick<PageRow, "slug" | "live_seo" | "updated_at">>),
      config.sitemap.includeBlog ? c.env.DB.prepare("SELECT slug, updated_at FROM sektor_blog_posts WHERE status = 'published'").all<Pick<PostRow, "slug" | "updated_at">>().then(rows<Pick<PostRow, "slug" | "updated_at">>) : Promise.resolve([]),
    ]);
    const urls: { loc: string; lastmod?: string }[] = [
      ...pages.filter((page) => !(JSON.parse(page.live_seo || "{}") as { noindex?: boolean }).noindex).map((page) => ({ loc: pathOf(page.slug), lastmod: page.updated_at })),
      ...posts.map((post) => ({ loc: `/blog/${post.slug}`, lastmod: post.updated_at })),
      ...(config.sitemap.includePlugins ? PLUGINS.map((plugin) => ({ loc: `/plugins/${plugin.slug}` })) : []),
    ].filter((entry) => !config.sitemap.exclude.some((path) => entry.loc === path || entry.loc.startsWith(`${path.replace(/\/$/, "")}/`)));
    const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${esc(origin + u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod.slice(0, 10)}</lastmod>` : ""}</url>`).join("\n")}\n</urlset>\n`;
    return c.body(body, 200, { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=600" });
  });
}

export function registerSeo(app: Hono<AppEnv>): void {
  app.get("/api/seo/config", async (c) => reply(c, "GET /api/seo/config", await loadSeoConfig(c.env)));
  app.put("/api/seo/config", async (c) => {
    const body = await readBody(c, seoConfigSchema.partial(), 16_384);
    const saved = await saveSeoConfig(c.env, { ...(await loadSeoConfig(c.env)), ...body } as SeoConfig);
    c.set("audit", { action: "seo.config", target: "seo:site", keys: body });
    return reply(c, "PUT /api/seo/config", saved);
  });
  app.get("/api/seo/audit", async (c) => reply(c, "GET /api/seo/audit", await auditSite(c.env)));
  app.post("/api/seo/fix", async (c) => {
    const body = await readBody(c, z.strictObject({ slug: z.string().max(64), issueIds: z.array(z.string().max(40)).max(20).optional(), publish: z.boolean().optional() }), 4096);
    const audit = await auditSite(c.env);
    const page = audit.pages.find((entry) => entry.slug === body.slug);
    if (!page) throw new ApiException("NOT_FOUND", `No page "${body.slug}".`);
    await fixPage(app, c, body.slug, page, body.issueIds, body.publish ?? false);
    c.set("audit", { action: "seo.fix", target: `page:${body.slug}`, keys: body });
    const after = (await auditSite(c.env)).pages.find((entry) => entry.slug === body.slug)!;
    return reply(c, "POST /api/seo/fix", after);
  });
  app.post("/api/seo/autoconfig", async (c) => {
    const body = await readBody(c, z.strictObject({ publish: z.boolean().optional() }), 1024).catch(() => ({ publish: false }));
    const context = await loadContext(c.env);
    const current = await loadSeoConfig(c.env);
    const name = resolveText(String(context.factMap.site_name ?? context.manifest.site.name), context.factMap);
    const tagline = resolveText(String(context.factMap.site_tagline ?? context.manifest.site.tagline), context.factMap);
    const changed: string[] = [];
    const next: SeoConfig = structuredClone(current);
    const set = <K extends keyof SeoConfig>(key: K, value: SeoConfig[K], label: string) => { next[key] = value; changed.push(label); };
    if (current.titleTemplate === "%s") set("titleTemplate", `%s | ${name}`.slice(0, 80), `Title template "%s | ${name}"`);
    if (!current.defaultDescription && tagline) set("defaultDescription", tagline.slice(0, 200), "Default description from the site tagline");
    if (!current.organization.name) { next.organization = { ...next.organization, name }; changed.push(`Organization name "${name}"`); }
    if (!current.sitemap.enabled) set("sitemap", { ...current.sitemap, enabled: true }, "Sitemap turned on");
    if (!current.robots.indexSite) changed.push("Left the site hidden from search (you turned that on yourself)");
    next.autoConfiguredAt = now();
    const config = await saveSeoConfig(c.env, next);
    const audit = await auditSite(c.env);
    const fixedPages: string[] = [];
    const published: string[] = [];
    for (const page of audit.pages) {
      const ids = page.issues.filter((issue) => issue.fix && issue.id !== "noindex").map((issue) => issue.id);
      if (!ids.length) continue;
      if (await fixPage(app, c, page.slug, page, ids, body.publish ?? false)) { fixedPages.push(page.slug); if (body.publish) published.push(page.slug); }
    }
    c.set("audit", { action: "seo.autoconfig", target: "seo:site", keys: { changed, fixedPages } });
    return reply(c, "POST /api/seo/autoconfig", { config, changed, fixedPages, published });
  });
}
