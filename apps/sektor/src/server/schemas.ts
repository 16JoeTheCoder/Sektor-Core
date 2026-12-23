/** The active schema manifest and how a new one is merged into a running site. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Hono } from "hono";
import { deepEqual, loadManifest, sha256Hex, type PageContent, type RouteRes, type SiteSchemaManifest } from "@sektor/core";
import { loadContext, now, pagePath, rows, type SiteContext } from "./db";
import { ApiException, readJson, reply, type AppEnv } from "./http";
import { commitPages, preparePage, reportFor, rescorePages, type PageWrite } from "./pages";

/** Adds pages and facts that are new to the manifest and updates section fields. Existing content is never touched. */
export async function syncManifest(env: Env, manifest: SiteSchemaManifest, author: string, extra: D1PreparedStatement[] = []): Promise<RouteRes<"POST /api/schemas/sync">> {
  const current = await loadContext(env);
  const old = current.manifest;
  const stored = rows<{ slug: string }>(await env.DB.prepare("SELECT slug FROM sektor_pages").all()).map((row) => row.slug);
  // Something an editor deleted is still in the old manifest, so it does not come back on the next sync.
  const newPages = manifest.pages.filter((page) => !stored.includes(page.slug) && !old.pages.some((entry) => entry.slug === page.slug));
  const newFacts = manifest.facts.filter((fact) => !Object.hasOwn(current.factMap, fact.key) && !old.facts.some((entry) => entry.key === fact.key));
  const missing = (from: SiteSchemaManifest, other: SiteSchemaManifest) =>
    from.sections.filter((section) => !other.sections.some((entry) => entry.type === section.type)).map((section) => `section:${section.type}`);
  const added = [...missing(manifest, old), ...newPages.map((page) => `page:${page.slug}`), ...newFacts.map((fact) => `fact:${fact.key}`)];
  const removed = missing(old, manifest);
  const changed = manifest.sections.filter((section) => {
    const before = old.sections.find((entry) => entry.type === section.type);
    return before && !deepEqual(before, section);
  }).map((section) => `section:${section.type}`);
  if (!deepEqual(old.site, manifest.site)) changed.push("site");

  const ctx: SiteContext = {
    ...current, manifest, factMap: { ...current.factMap, ...Object.fromEntries(newFacts.map((fact) => [fact.key, fact.value])) },
    knownPaths: [...current.knownPaths, ...newPages.map((page) => pagePath(page.slug))],
  };
  const writes = newPages.map((page): PageWrite => {
    const content: PageContent = { title: page.title, seo: page.seo, sections: page.sections };
    return preparePage(ctx, { before: null, slug: page.slug, content, publish: reportFor(ctx, content).passed, kind: "seed", author });
  });
  const json = JSON.stringify(manifest);
  await commitPages(env, ctx, writes, [
    env.DB.prepare("UPDATE sektor_schemas SET manifest = ?1, hash = ?2, updated_at = ?3 WHERE id = 'site'").bind(json, await sha256Hex(json), now()),
    env.DB.prepare(`INSERT INTO sektor_facts (key, label, type, value, updated_at)
      SELECT value->>'key', value->>'label', value->>'type', value->>'value', ?2 FROM json_each(?1) WHERE true ON CONFLICT (key) DO NOTHING`)
      .bind(JSON.stringify(newFacts.map((fact) => ({ ...fact, value: JSON.stringify(fact.value) }))), now()),
    ...extra,
  ]);
  if (changed.length || removed.length) await rescorePages(env, ctx);
  return { added, changed, removed };
}

export function registerSchemas(app: Hono<AppEnv>): void {
  app.get("/api/schemas", async (c) => reply(c, "GET /api/schemas", (await loadContext(c.env)).manifest));

  app.post("/api/schemas/sync", async (c) => {
    const loaded = loadManifest(await readJson(c.req.raw));
    if (!loaded.ok) throw new ApiException("VALIDATION", `${loaded.issues[0]?.path} ${loaded.issues[0]?.message}`, loaded.issues);
    const result = await syncManifest(c.env, loaded.manifest, c.get("principal").label);
    c.set("audit", { action: "schema.sync", target: "schema" });
    return reply(c, "POST /api/schemas/sync", result);
  });
}
