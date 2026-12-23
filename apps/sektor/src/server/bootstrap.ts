/** Creates the schema and seed on first use. A warm database costs one statement per isolate. */
import ddl from "../db/schema.sql?raw";
import bundled from "../../sektor.schema.json";
import { loadManifest, type SiteSchemaManifest } from "@sektor/core";
import { now, rows } from "./db";
import { ApiException } from "./http";
import { buildSeed } from "./seed";
import { syncManifest } from "./schemas";

const SCHEMA_VERSION = "2";

/** One statement per ';' once comment lines are removed. */
const statements = ddl.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n").split(";").map((sql) => sql.trim()).filter(Boolean);

/** FNV-1a: only used to notice that a deploy carries a different manifest. */
function checksum(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16);
}

function bundledManifest(): SiteSchemaManifest {
  const loaded = loadManifest(bundled);
  if (!loaded.ok) {
    const [issue] = loaded.issues;
    throw new ApiException("INTERNAL", `sektor.schema.json is not valid: ${issue?.path} ${issue?.message}`);
  }
  return loaded.manifest;
}

const bundleHash = checksum(JSON.stringify(bundled));

const FRESH = "NOT EXISTS (SELECT 1 FROM sektor_meta WHERE key = 'schema_version')";

/**
 * Seeds every table in one transaction. Each insert only runs while schema_version is missing and the last one
 * writes it, so when two cold starts race the second finds the marker and inserts nothing.
 */
async function seed(env: Env): Promise<void> {
  const manifest = bundledManifest();
  const data = buildSeed(manifest, new Date());
  const insert = (sql: string, source: unknown[]) => env.DB.prepare(`${sql} FROM json_each(?1) WHERE ${FRESH}`).bind(JSON.stringify(source));
  const at = now();
  await env.DB.batch([
    insert(`INSERT OR IGNORE INTO sektor_modules (slug, id, label, icon, grp, enabled, sort_order, built_in, updated_at)
      SELECT value->>'slug', value->>'id', value->>'label', value->>'icon', value->>'group', 1, value->>'sort', 1, value->>'at'`, data.modules),
    env.DB.prepare(`INSERT OR IGNORE INTO sektor_schemas (id, manifest, hash, updated_at) SELECT 'site', ?1, ?2, ?3 WHERE ${FRESH}`).bind(JSON.stringify(manifest), bundleHash, at),
    insert(`INSERT OR IGNORE INTO sektor_pages (slug, title, status, rev, draft_sections, live_sections, seo, live_seo, live_title, launch_score, sort_order, updated_at)
      SELECT value->>'slug', value->>'title', 'published', 1, value->>'sections', value->>'sections', value->>'seo', value->>'seo', value->>'title', value->>'score', value->>'sort', value->>'at'`, data.pages),
    insert(`INSERT OR IGNORE INTO sektor_page_revisions (slug, rev, title, kind, author, launch_score, sections, seo, created_at)
      SELECT value->>'slug', 1, value->>'title', 'seed', value->>'author', value->>'score', value->>'sections', value->>'seo', value->>'at'`, data.pages),
    insert(`INSERT OR IGNORE INTO sektor_blog_posts (slug, title, excerpt, body, cover, tags, author, seo, status, rev, seo_score, reading_minutes, published_at, updated_at)
      SELECT value->>'slug', value->>'title', value->>'excerpt', value->>'body', NULL, value->>'tags', value->>'author', value->>'seo', 'published', 1, value->>'score', value->>'minutes', value->>'at', value->>'at'`, data.posts),
    insert(`INSERT OR IGNORE INTO sektor_facts (key, label, type, value, updated_at)
      SELECT value->>'key', value->>'label', value->>'type', value->>'value', value->>'at'`, data.facts),
    insert("INSERT OR IGNORE INTO sektor_facts_refs (fact_key, page_slug) SELECT value->>'key', value->>'slug'", data.refs),
    env.DB.prepare(`INSERT OR IGNORE INTO sektor_theme (id, tokens, rev, updated_at) SELECT 'site', ?1, 1, ?2 WHERE ${FRESH}`).bind(data.theme, at),
    insert(`INSERT OR IGNORE INTO sektor_snapshots (id, target, label, author, ops, reverse_ops, changes, rev_before, rev_after, score_before, score_after, tokens_saved, sample, created_at)
      SELECT value->>'id', value->>'target', value->>'label', value->>'author', value->>'ops', value->>'reverse', value->>'changes', value->>'rev', value->>'rev', value->>'score', value->>'score', value->>'tokens', 1, value->>'at'`, data.snapshots),
    insert(`INSERT OR IGNORE INTO sektor_telemetry_events (day, kind, key, count, samples, tokens, sample)
      SELECT value->>'day', value->>'kind', value->>'key', value->>'count', value->>'samples', value->>'tokens', 1`, data.telemetry),
    insert("INSERT OR IGNORE INTO sektor_meta (key, value) SELECT value->>'key', value->>'value'",
      [...data.meta, { key: "bundle_hash", value: bundleHash }, { key: "schema_version", value: SCHEMA_VERSION }]),
  ]);
}

/**
 * Only the finished state is remembered. Sharing the pending promise between requests would tie one visitor's
 * request to another's I/O, which Workers does not allow.
 */
let ready = false;

export async function ensureReady(env: Env): Promise<void> {
  if (ready) return;
  let meta: Map<string, string>;
  try {
    const result = await env.DB.prepare("SELECT key, value FROM sektor_meta WHERE key IN ('schema_version', 'bundle_hash')").all();
    meta = new Map(rows<{ key: string; value: string }>(result).map((row) => [row.key, row.value]));
  } catch (error) {
    if (!(error instanceof Error && error.message.includes("no such table"))) throw error;
    meta = new Map();
  }
  if (meta.get("schema_version") !== SCHEMA_VERSION) {
    await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));
    if (meta.has("schema_version")) await env.DB.prepare("UPDATE sektor_meta SET value = ?1 WHERE key = 'schema_version'").bind(SCHEMA_VERSION).run();
    else await seed(env);
  } else if (meta.get("bundle_hash") !== bundleHash) {
    // A new deploy brought a new schema file. Manifests pushed by the CLI since the last deploy stay otherwise.
    await syncManifest(env, bundledManifest(), "Deploy", [
      env.DB.prepare("UPDATE sektor_meta SET value = ?1 WHERE key = 'bundle_hash'").bind(bundleHash),
    ]);
  }
  ready = true;
}
