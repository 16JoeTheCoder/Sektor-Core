/** Blog posts. A post has one body: saving a published post changes what readers see. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Hono } from "hono";
import { z } from "zod";
import {
  blogInputSchema, blogUpdateSchema, countWords, evaluatePost, isSafeMediaUrl,
  type BlogInput, type BlogPost, type PolicyReport, type PublishStatus,
} from "@sektor/core";
import { bumpVersion, guard, now, parse, type PostRow } from "./db";
import { ApiException, notFound, readBody, reply, type AppEnv } from "./http";
import { assertRev } from "./pages";
import { emitAfter } from "./events";

export const toInput = (row: PostRow): BlogInput => ({
  slug: row.slug, title: row.title, excerpt: row.excerpt, body: row.body, cover: row.cover ? parse(row.cover) : null, tags: parse(row.tags), author: row.author, seo: parse(row.seo),
});
export const toPost = (row: PostRow): BlogPost => ({
  ...toInput(row), status: row.status, _rev: row.rev, seoScore: row.seo_score, readingMinutes: row.reading_minutes, publishedAt: row.published_at, updatedAt: row.updated_at,
});

export async function findPost(env: Env, slug: string): Promise<PostRow | null> {
  return env.DB.prepare("SELECT * FROM sektor_blog_posts WHERE slug = ?1").bind(slug).first<PostRow>();
}
export async function getPost(env: Env, slug: string): Promise<PostRow> {
  const row = await findPost(env, slug);
  if (!row) throw notFound(`The post "${slug}"`);
  return row;
}

/** Published posts must pass the same gate as pages, whichever way they were edited. */
export function checkPost(input: BlogInput, status: PublishStatus): PolicyReport {
  for (const [path, url] of [["/cover/url", input.cover?.url], ["/seo/ogImage", input.seo.ogImage]] as const) {
    if (url && !isSafeMediaUrl(url)) throw new ApiException("VALIDATION", "Images must use a site path or an https link.", [{ path, message: "This address is not allowed." }]);
  }
  const report = evaluatePost(input);
  if (status === "published" && !report.passed) {
    const reason = report.checks.find((check) => check.status === "fail");
    throw new ApiException("POLICY_BLOCKED", reason ? `${reason.label}: ${reason.detail}` : "This post is not ready to publish.", report);
  }
  return report;
}

export async function writePost(env: Env, before: PostRow | null, input: BlogInput, status: PublishStatus, extra: D1PreparedStatement[] = []): Promise<PostRow> {
  const report = checkPost(input, status);
  const at = now();
  const row: PostRow = {
    slug: input.slug, title: input.title, excerpt: input.excerpt, body: input.body, cover: input.cover ? JSON.stringify(input.cover) : null, tags: JSON.stringify(input.tags),
    author: input.author, seo: JSON.stringify(input.seo), status, rev: (before?.rev ?? 0) + 1, seo_score: report.score,
    reading_minutes: Math.max(1, Math.round(countWords(input.body) / 220)), published_at: status === "published" ? (before?.published_at ?? at) : (before?.published_at ?? null), updated_at: at,
  };
  const renamed = before !== null && before.slug !== input.slug;
  const statements = [guard(env, "post", before?.slug ?? input.slug, before?.rev ?? null)];
  if (renamed) statements.push(guard(env, "post", input.slug, null), env.DB.prepare("DELETE FROM sektor_blog_posts WHERE slug = ?1").bind(before.slug));
  statements.push(
    env.DB.prepare(`INSERT OR REPLACE INTO sektor_blog_posts (slug, title, excerpt, body, cover, tags, author, seo, status, rev, seo_score, reading_minutes, published_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)`).bind(
      row.slug, row.title, row.excerpt, row.body, row.cover, row.tags, row.author, row.seo, row.status, row.rev, row.seo_score, row.reading_minutes, row.published_at, row.updated_at),
    ...extra,
    bumpVersion(env),
  );
  await env.DB.batch(statements);
  return row;
}

export async function listPosts(env: Env): Promise<BlogPost[]> {
  const { results } = await env.DB.prepare("SELECT * FROM sektor_blog_posts ORDER BY COALESCE(published_at, updated_at) DESC LIMIT 500").all<PostRow>();
  return results.map(toPost);
}

const publishSchema = z.strictObject({ _rev: z.number().int(), unpublish: z.boolean().optional() });

export function registerBlog(app: Hono<AppEnv>): void {
  const taken = (slug: string) => new ApiException("CONFLICT", `A post already uses "/blog/${slug}".`);

  app.get("/api/blog", async (c) => reply(c, "GET /api/blog", await listPosts(c.env)));
  app.get("/api/blog/:slug", async (c) => reply(c, "GET /api/blog/:slug", toPost(await getPost(c.env, c.req.param("slug")))));

  app.post("/api/blog", async (c) => {
    const body = await readBody(c, blogInputSchema);
    if (await findPost(c.env, body.slug)) throw taken(body.slug);
    const row = await writePost(c.env, null, body, "draft");
    c.set("audit", { action: "post.create", target: `blog:${row.slug}`, keys: body });
    return reply(c, "POST /api/blog", toPost(row), 201);
  });

  app.put("/api/blog/:slug", async (c) => {
    const { _rev, ...fields } = await readBody(c, blogUpdateSchema);
    const before = await getPost(c.env, c.req.param("slug"));
    assertRev(before.rev, _rev);
    const sent = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
    const input: BlogInput = { ...toInput(before), ...sent };
    if (input.slug !== before.slug && (await findPost(c.env, input.slug))) throw taken(input.slug);
    const row = await writePost(c.env, before, input, before.status);
    c.set("audit", { action: "post.save", target: `blog:${row.slug}`, keys: fields });
    return reply(c, "PUT /api/blog/:slug", toPost(row));
  });

  app.delete("/api/blog/:slug", async (c) => {
    const { slug } = await getPost(c.env, c.req.param("slug"));
    await c.env.DB.batch([c.env.DB.prepare("DELETE FROM sektor_blog_posts WHERE slug = ?1").bind(slug), bumpVersion(c.env)]);
    c.set("audit", { action: "post.delete", target: `blog:${slug}` });
    return reply(c, "DELETE /api/blog/:slug", { deleted: true });
  });

  app.post("/api/blog/:slug/publish", async (c) => {
    const body = await readBody(c, publishSchema);
    const before = await getPost(c.env, c.req.param("slug"));
    assertRev(before.rev, body._rev);
    const row = await writePost(c.env, before, toInput(before), body.unpublish ? "draft" : "published");
    c.set("audit", { action: body.unpublish ? "post.unpublish" : "post.publish", target: `blog:${row.slug}` });
    if (!body.unpublish) emitAfter(c, "blog.published", { slug: row.slug, title: row.title });
    return reply(c, "POST /api/blog/:slug/publish", toPost(row));
  });
}
