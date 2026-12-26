/** D1 helpers, row shapes and the single-statement site context. */
import type { D1PreparedStatement, D1Result } from "@cloudflare/workers-types";
import type { FactRecord, FactValue, SiteSchemaManifest, ThemeTokens } from "@sektor/core";
import { ApiException } from "./http";

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
export const parse = <T>(text: string): T => JSON.parse(text) as T;
export const rows = <T>(result: D1Result<unknown> | undefined): T[] => (result?.results ?? []) as T[];

/** Every content write bumps this counter; KV cache keys include it, so stale entries are never read. */
export const bumpVersion = (env: Env): D1PreparedStatement =>
  env.DB.prepare("UPDATE sektor_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'content_version'");

/**
 * Guards insert NULL into a NOT NULL column when the expectation fails, which aborts and rolls back the whole batch.
 * `expected` null means the row must not exist yet.
 */
const GUARDS = {
  post: "INSERT INTO sektor_meta (key, value) SELECT 'guard', NULL WHERE (SELECT rev FROM sektor_blog_posts WHERE slug = ?1) IS NOT ?2",
  record: "INSERT INTO sektor_meta (key, value) SELECT 'guard', NULL WHERE (SELECT rev FROM sektor_module_records WHERE id = ?1) IS NOT ?2",
  theme: "INSERT INTO sektor_meta (key, value) SELECT 'guard', NULL WHERE (SELECT rev FROM sektor_theme WHERE id = ?1) IS NOT ?2",
} as const;
export const guard = (env: Env, table: keyof typeof GUARDS, key: string, expected: number | null): D1PreparedStatement =>
  env.DB.prepare(GUARDS[table]).bind(key, expected);

export interface PageRow {
  slug: string; title: string; status: "draft" | "published"; rev: number; draft_sections: string; live_sections: string; seo: string;
  live_seo: string; live_title: string; launch_score: number; sort_order: number; updated_at: string;
}
export interface PostRow {
  slug: string; title: string; excerpt: string; body: string; cover: string | null; tags: string; author: string; seo: string;
  status: "draft" | "published"; rev: number; seo_score: number; reading_minutes: number; published_at: string | null; updated_at: string;
}

export interface SiteContext {
  manifest: SiteSchemaManifest;
  theme: { tokens: ThemeTokens; rev: number; updatedAt: string };
  facts: Omit<FactRecord, "usedInPages">[];
  factMap: Record<string, FactValue>;
  pages: { slug: string; title: string; status: "draft" | "published"; description: string }[];
  posts: { slug: string; title: string; description: string }[];
  version: number;
  knownPaths: string[];
}

const CONTEXT_SQL = `SELECT
  (SELECT manifest FROM sektor_schemas WHERE id = 'site') AS manifest,
  (SELECT json_object('tokens', json(tokens), 'rev', rev, 'updatedAt', updated_at) FROM sektor_theme WHERE id = 'site') AS theme,
  (SELECT json_group_array(json_object('key', key, 'label', label, 'type', type, 'value', json(value), 'updatedAt', updated_at))
     FROM (SELECT * FROM sektor_facts ORDER BY rowid)) AS facts,
  (SELECT json_group_array(json_object('slug', slug, 'title', CASE status WHEN 'published' THEN live_title ELSE title END, 'status', status,
     'description', json_extract(CASE status WHEN 'published' THEN live_seo ELSE seo END, '$.description')))
     FROM (SELECT * FROM sektor_pages ORDER BY sort_order, slug)) AS pages,
  (SELECT json_group_array(json_object('slug', slug, 'title', title, 'description', excerpt))
     FROM (SELECT slug, title, excerpt FROM sektor_blog_posts WHERE status = 'published' ORDER BY published_at DESC)) AS posts,
  (SELECT CAST(value AS INTEGER) FROM sektor_meta WHERE key = 'content_version') AS version`;

/**
 * Isolate cache of the parsed context, keyed by content_version. Every content write bumps that counter, so a warm
 * request reads one integer instead of the 85 KB manifest. The 60 s ceiling bounds any write that forgot to bump.
 * Callers treat the context as read-only (they spread it, never mutate it).
 */
let contextCache: { ctx: SiteContext; at: number; db: unknown } | null = null;
const CONTEXT_TTL_MS = 60_000;

/** Drops the isolate copy (tests and rewinds call this; normal writes rely on content_version). */
export const clearContextCache = (): void => { contextCache = null; };

/** Manifest, theme, facts and routes. Load it once per request and pass it down. */
export async function loadContext(env: Env): Promise<SiteContext> {
  const cached = contextCache;
  if (cached && cached.db === env.DB && Date.now() - cached.at < CONTEXT_TTL_MS) {
    const version = await env.DB.prepare("SELECT CAST(value AS INTEGER) AS v FROM sektor_meta WHERE key = 'content_version'").first<{ v: number }>();
    if (version?.v === cached.ctx.version) return cached.ctx;
  }
  const ctx = await readContext(env);
  contextCache = { ctx, at: Date.now(), db: env.DB };
  return ctx;
}

async function readContext(env: Env): Promise<SiteContext> {
  const row = await env.DB.prepare(CONTEXT_SQL).first<Record<"manifest" | "theme" | "facts" | "pages" | "posts", string> & { version: number }>();
  if (!row?.manifest || !row.theme) throw new ApiException("INTERNAL", "The site has not finished setting up. Try again in a moment.");
  const facts = parse<SiteContext["facts"]>(row.facts);
  const pages = parse<SiteContext["pages"]>(row.pages);
  const posts = parse<SiteContext["posts"]>(row.posts);
  return {
    manifest: parse(row.manifest), theme: parse(row.theme), facts, pages, posts, version: row.version,
    factMap: Object.fromEntries(facts.map((fact) => [fact.key, fact.value])),
    knownPaths: ["/", "/blog", "/admin", "/llms.txt", ...pages.map((page) => pagePath(page.slug)), ...posts.map((post) => `/blog/${post.slug}`)],
  };
}

export const pagePath = (slug: string) => (slug === "home" ? "/" : `/${slug}`);

/** Cookies straight from a Request, for code that runs outside Hono. */
export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}
