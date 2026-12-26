/** Pages: drafts, publishing, revisions and the one write path every page change goes through. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Hono } from "hono";
import { z } from "zod";
import {
  collectFactRefs, deepEqual, diffPage, duplicateIds, evaluatePage, inspectSections, isSafeMediaUrl, pageCreateSchema, pageUpdateSchema,
  type PageContent, type PageDetail, type PageRevision, type PageSummary, type PolicyReport, type SectionInstance,
} from "@sektor/core";
import { bumpVersion, loadContext, now, parse, rows, type PageRow, type SiteContext } from "./db";
import { ApiException, notFound, readBody, reply, type AppEnv } from "./http";
import { emitAfter } from "./events";

const RESERVED = new Set(["admin", "api", "mcp", "media", "blog", "images", "assets", "preview", "llms", "fonts"]);

export const draftOf = (row: PageRow): PageContent => ({ title: row.title, seo: parse(row.seo), sections: parse(row.draft_sections) });
export const liveOf = (row: PageRow): PageContent => ({ title: row.live_title, seo: parse(row.live_seo), sections: parse(row.live_sections) });

export async function getPage(env: Env, slug: string): Promise<PageRow> {
  const row = await env.DB.prepare("SELECT * FROM sektor_pages WHERE slug = ?1").bind(slug).first<PageRow>();
  if (!row) throw notFound(`The page "${slug}"`);
  return row;
}

export const reportFor = (ctx: SiteContext, content: PageContent): PolicyReport => evaluatePage({
  ...content, schemas: ctx.manifest.sections, facts: ctx.factMap, theme: ctx.theme.tokens, knownPaths: ctx.knownPaths,
});

export const isInSync = (row: PageRow) => row.status === "published" && deepEqual(draftOf(row), liveOf(row));

export function toDetail(row: PageRow, report: PolicyReport): PageDetail {
  const draft = draftOf(row);
  return {
    slug: row.slug, title: row.title, status: row.status, _rev: row.rev, draftSections: draft.sections, liveSections: parse(row.live_sections),
    seo: draft.seo, launchScore: report.score, updatedAt: row.updated_at, report, hasUnpublishedChanges: !isInSync(row),
  };
}

/** Refuses content that cannot be stored safely. Unfinished content is allowed and shows up in the report. */
export function assertStorable(ctx: SiteContext, slug: string, content: PageContent): void {
  const allowed = ctx.manifest.pages.find((page) => page.slug === slug)?.allowedSections;
  const issues = inspectSections(content.sections, ctx.manifest.sections, allowed)
    .filter((issue) => issue.level === "structure").map(({ path, message }) => ({ path, message }));
  if (content.seo.ogImage && !isSafeMediaUrl(content.seo.ogImage)) issues.push({ path: "/seo/ogImage", message: "The share image must be a site path or an https link." });
  for (const id of duplicateIds(content.sections)) issues.push({ path: "/sections", message: `Section id "${id}" is used twice.` });
  if (issues[0]) throw new ApiException("VALIDATION", issues[0].message, issues);
}

export interface PageWrite { before: PageRow | null; slug: string; content: PageContent; publish: boolean; kind: PageRevision["kind"]; author: string; report: PolicyReport }

/** Validates one change and applies the publishing gate. Nothing is written yet. */
export function preparePage(ctx: SiteContext, change: Omit<PageWrite, "report">): PageWrite {
  assertStorable(ctx, change.slug, change.content);
  const report = reportFor(ctx, change.content);
  if (change.publish && !report.passed) {
    const reason = report.checks.find((check) => check.status === "fail");
    throw new ApiException("POLICY_BLOCKED", reason ? `${reason.label}: ${reason.detail}` : "This page is not ready to publish.", report);
  }
  return { ...change, report };
}

/**
 * Writes any number of pages in one transaction with a fixed number of statements. The first statement aborts
 * everything when a page has moved past the revision that was read.
 */
export async function commitPages(env: Env, ctx: SiteContext, writes: PageWrite[], extra: D1PreparedStatement[] = []): Promise<PageRow[]> {
  const at = now();
  const next = writes.map(({ before, slug, content, publish, report }): PageRow => {
    const draft = JSON.stringify(content.sections);
    const seo = JSON.stringify(content.seo);
    return {
      slug, title: content.title, status: publish ? "published" : (before?.status ?? "draft"), rev: (before?.rev ?? 0) + 1, draft_sections: draft, seo,
      live_sections: publish ? draft : (before?.live_sections ?? "[]"), live_seo: publish ? seo : (before?.live_seo ?? "{}"),
      live_title: publish ? content.title : (before?.live_title ?? ""), launch_score: report.score, sort_order: before?.sort_order ?? 0, updated_at: at,
    };
  });
  const payload = JSON.stringify(next.map((row, i) => ({ ...row, expected: writes[i]?.before?.rev ?? null, kind: writes[i]?.kind, author: writes[i]?.author })));
  const refs = next.flatMap((row) => {
    const used = [...collectFactRefs(parse<SectionInstance[]>(row.draft_sections), ctx.manifest.sections, parse(row.seo))];
    if (row.status === "published") used.push(...collectFactRefs(parse<SectionInstance[]>(row.live_sections), ctx.manifest.sections, parse(row.live_seo)));
    return [...new Set(used.map((use) => use.key))].map((key) => ({ key, slug: row.slug }));
  });
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO sektor_meta (key, value) SELECT 'guard', NULL FROM json_each(?1) AS j
      LEFT JOIN sektor_pages AS p ON p.slug = j.value->>'slug' WHERE p.rev IS NOT (j.value->>'expected')`).bind(payload),
    env.DB.prepare(`INSERT INTO sektor_page_revisions (slug, rev, title, kind, author, launch_score, sections, seo, created_at)
      SELECT value->>'slug', value->>'rev', value->>'title', value->>'kind', value->>'author', value->>'launch_score', value->>'draft_sections', value->>'seo', value->>'updated_at'
      FROM json_each(?1)`).bind(payload),
    env.DB.prepare(`INSERT INTO sektor_pages (slug, title, status, rev, draft_sections, live_sections, seo, live_seo, live_title, launch_score, sort_order, updated_at)
      SELECT value->>'slug', value->>'title', value->>'status', value->>'rev', value->>'draft_sections', value->>'live_sections', value->>'seo', value->>'live_seo', value->>'live_title',
        value->>'launch_score', (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM sektor_pages), value->>'updated_at' FROM json_each(?1) WHERE true
      ON CONFLICT (slug) DO UPDATE SET title = excluded.title, status = excluded.status, rev = excluded.rev, draft_sections = excluded.draft_sections,
        live_sections = excluded.live_sections, seo = excluded.seo, live_seo = excluded.live_seo, live_title = excluded.live_title,
        launch_score = excluded.launch_score, updated_at = excluded.updated_at`).bind(payload),
    env.DB.prepare("DELETE FROM sektor_facts_refs WHERE page_slug IN (SELECT value->>'slug' FROM json_each(?1))").bind(payload),
    env.DB.prepare("INSERT INTO sektor_facts_refs (fact_key, page_slug) SELECT value->>'key', value->>'slug' FROM json_each(?1)").bind(JSON.stringify(refs)),
    ...extra,
    bumpVersion(env),
  ]);
  return next;
}

export async function savePage(env: Env, ctx: SiteContext, change: Omit<PageWrite, "report">, extra: D1PreparedStatement[] = []): Promise<PageDetail> {
  const write = preparePage(ctx, change);
  const [row] = await commitPages(env, ctx, [write], extra);
  if (!row) throw new ApiException("INTERNAL", "The page was not saved.");
  return toDetail(row, write.report);
}

export function assertRev(current: number, sent: number): void {
  if (current !== sent) {
    throw new ApiException("REV_CONFLICT", `This changed after you opened it (revision ${current}, you have ${sent}). Reload it and try again.`, { currentRev: current });
  }
}

export function assertNewSlug(slug: string): void {
  if (RESERVED.has(slug)) throw new ApiException("VALIDATION", `"/${slug}" is used by the system. Choose another address.`, [{ path: "/slug", message: "This address is reserved." }]);
}

export function deletePageStatements(env: Env, slug: string): D1PreparedStatement[] {
  return [
    env.DB.prepare("DELETE FROM sektor_page_revisions WHERE slug = ?1").bind(slug),
    env.DB.prepare("DELETE FROM sektor_facts_refs WHERE page_slug = ?1").bind(slug),
    env.DB.prepare("DELETE FROM sektor_branch_entries WHERE page_slug = ?1").bind(slug),
    env.DB.prepare("DELETE FROM sektor_pages WHERE slug = ?1").bind(slug),
    bumpVersion(env),
  ];
}

/** Refreshes stored scores after something every page depends on has changed, such as the theme or a fact. */
export async function rescorePages(env: Env, ctx: SiteContext, slugs?: string[]): Promise<void> {
  const { results } = await env.DB.prepare("SELECT * FROM sektor_pages WHERE ?1 IS NULL OR slug IN (SELECT value FROM json_each(?1))")
    .bind(slugs ? JSON.stringify(slugs) : null).all<PageRow>();
  const changed = results.map((row) => ({ slug: row.slug, was: row.launch_score, score: reportFor(ctx, draftOf(row)).score })).filter((row) => row.was !== row.score);
  if (changed.length === 0) return;
  await env.DB.prepare("UPDATE sektor_pages SET launch_score = j.value->>'score' FROM json_each(?1) AS j WHERE sektor_pages.slug = j.value->>'slug'")
    .bind(JSON.stringify(changed)).run();
}

export async function listPages(env: Env): Promise<PageSummary[]> {
  const { results } = await env.DB.prepare("SELECT * FROM sektor_pages ORDER BY sort_order, slug").all<PageRow>();
  return results.map((row) => {
    const types = parse<SectionInstance[]>(row.draft_sections).map((section) => section.type);
    return {
      slug: row.slug, title: row.title, status: row.status, _rev: row.rev, sectionCount: types.length, launchScore: row.launch_score,
      updatedAt: row.updated_at, hasUnpublishedChanges: !isInSync(row), sectionTypes: [...new Set(types)],
    };
  });
}

interface RevisionRow { rev: number; slug: string; title: string; kind: PageRevision["kind"]; author: string; created_at: string; launch_score: number; sections: string; seo: string }

async function listRevisions(env: Env, ctx: SiteContext, slug: string): Promise<PageRevision[]> {
  const result = await env.DB.prepare("SELECT * FROM sektor_page_revisions WHERE slug = ?1 ORDER BY rev DESC LIMIT 51").bind(slug).all();
  const all = rows<RevisionRow>(result).map((row) => ({ row, content: { title: row.title, seo: parse(row.seo), sections: parse(row.sections) } as PageContent }));
  return all.slice(0, 50).map(({ row, content }, i) => {
    const previous = all[i + 1]?.content;
    return {
      rev: row.rev, slug: row.slug, title: row.title, kind: row.kind, author: row.author, createdAt: row.created_at, launchScore: row.launch_score,
      sections: content.sections, seo: content.seo, changes: previous ? diffPage(previous, content, ctx.manifest.sections) : [],
    };
  });
}

const revSchema = z.strictObject({ _rev: z.number().int() });
const restoreSchema = z.strictObject({ publish: z.boolean().optional() });

export function registerPages(app: Hono<AppEnv>): void {
  app.get("/api/pages", async (c) => reply(c, "GET /api/pages", await listPages(c.env)));

  app.post("/api/pages", async (c) => {
    const body = await readBody(c, pageCreateSchema);
    assertNewSlug(body.slug);
    const ctx = await loadContext(c.env);
    if (ctx.pages.some((page) => page.slug === body.slug)) throw new ApiException("CONFLICT", `A page already uses "/${body.slug}".`);
    const content: PageContent = { title: body.title, seo: body.seo ?? { title: body.title, description: "" }, sections: body.sections ?? [] };
    const detail = await savePage(c.env, ctx, { before: null, slug: body.slug, content, publish: false, kind: "save", author: c.get("principal").label });
    c.set("audit", { action: "page.create", target: `page:${body.slug}`, keys: body });
    return reply(c, "POST /api/pages", detail, 201);
  });

  app.get("/api/pages/:slug", async (c) => {
    const [ctx, row] = await Promise.all([loadContext(c.env), getPage(c.env, c.req.param("slug"))]);
    return reply(c, "GET /api/pages/:slug", toDetail(row, reportFor(ctx, draftOf(row))));
  });

  app.put("/api/pages/:slug", async (c) => {
    const slug = c.req.param("slug");
    const body = await readBody(c, pageUpdateSchema);
    const [ctx, row] = await Promise.all([loadContext(c.env), getPage(c.env, slug)]);
    assertRev(row.rev, body._rev);
    const draft = draftOf(row);
    const content: PageContent = { title: body.title ?? draft.title, seo: body.seo ?? draft.seo, sections: body.draftSections ?? draft.sections };
    if (deepEqual(content, draft)) return reply(c, "PUT /api/pages/:slug", toDetail(row, reportFor(ctx, draft)));
    const detail = await savePage(c.env, ctx, { before: row, slug, content, publish: false, kind: "save", author: c.get("principal").label });
    c.set("audit", { action: "page.save", target: `page:${slug}`, keys: body });
    return reply(c, "PUT /api/pages/:slug", detail);
  });

  app.delete("/api/pages/:slug", async (c) => {
    const slug = c.req.param("slug");
    if (slug === "home") throw new ApiException("CONFLICT", "The home page cannot be deleted.");
    await getPage(c.env, slug);
    await c.env.DB.batch(deletePageStatements(c.env, slug));
    c.set("audit", { action: "page.delete", target: `page:${slug}` });
    return reply(c, "DELETE /api/pages/:slug", { deleted: true });
  });

  app.post("/api/pages/:slug/publish", async (c) => {
    const slug = c.req.param("slug");
    const body = await readBody(c, revSchema);
    const [ctx, row] = await Promise.all([loadContext(c.env), getPage(c.env, slug)]);
    assertRev(row.rev, body._rev);
    const detail = await savePage(c.env, ctx, { before: row, slug, content: draftOf(row), publish: true, kind: "publish", author: c.get("principal").label });
    c.set("audit", { action: "page.publish", target: `page:${slug}` });
    emitAfter(c, "page.published", { slug, title: detail.title, rev: detail._rev });
    return reply(c, "POST /api/pages/:slug/publish", detail);
  });

  app.get("/api/pages/:slug/revisions", async (c) => {
    const slug = c.req.param("slug");
    const [ctx] = await Promise.all([loadContext(c.env), getPage(c.env, slug)]);
    return reply(c, "GET /api/pages/:slug/revisions", await listRevisions(c.env, ctx, slug));
  });

  app.post("/api/pages/:slug/revisions/:rev/restore", async (c) => {
    const { slug, rev } = c.req.param();
    const body = await readBody(c, restoreSchema);
    const number = /^\d{1,9}$/.test(rev) ? Number(rev) : -1;
    const [ctx, row, revision] = await Promise.all([
      loadContext(c.env), getPage(c.env, slug),
      c.env.DB.prepare("SELECT * FROM sektor_page_revisions WHERE slug = ?1 AND rev = ?2").bind(slug, number).first<RevisionRow>(),
    ]);
    if (!revision) throw notFound(`Revision ${rev}`);
    const content: PageContent = { title: revision.title, seo: parse(revision.seo), sections: parse(revision.sections) };
    const detail = await savePage(c.env, ctx, { before: row, slug, content, publish: body.publish ?? false, kind: "restore", author: c.get("principal").label });
    c.set("audit", { action: "page.restore", target: `page:${slug}`, keys: body });
    return reply(c, "POST /api/pages/:slug/revisions/:rev/restore", detail);
  });
}
