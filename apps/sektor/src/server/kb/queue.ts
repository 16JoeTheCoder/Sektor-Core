/** v2.4.0 knowledge index queue: every content write appends a ref here in the same D1 batch; the indexer drains it. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { KbSource } from "@sektor/core";

/** `page:home`, `blog:launch-notes`, `memory:mem_x`, `np:NP-0001`, `sector:products/rec_x`, `chat:ops_x`, `docs:pack`. */
export type KbRef = `${KbSource}:${string}`;

export const kbRef = (source: KbSource, id: string): KbRef => `${source}:${id}`;

export function parseKbRef(ref: string): { source: KbSource; id: string } | null {
  const match = /^(memory|np|page|blog|sector|docs|chat|code):(.+)$/.exec(ref);
  return match ? { source: match[1] as KbSource, id: match[2]! } : null;
}

export const queueStatement = (env: Env, ref: KbRef, op: "upsert" | "delete" = "upsert"): D1PreparedStatement =>
  env.DB.prepare("INSERT INTO sektor_index_queue (chunk_ref, op, queued_at, attempts) VALUES (?1, ?2, ?3, 0) ON CONFLICT (chunk_ref) DO UPDATE SET op = excluded.op, queued_at = excluded.queued_at, attempts = 0")
    .bind(ref, op, new Date().toISOString());

/** Queues every indexable source. Used by the v6 migration, after a restore, and by Rebuild index. */
export function queueFullIndexStatements(env: Env, at: string): D1PreparedStatement[] {
  const q = (select: string) => env.DB.prepare(`INSERT OR IGNORE INTO sektor_index_queue (chunk_ref, op, queued_at, attempts) ${select}`).bind(at);
  return [
    q("SELECT 'page:' || slug, 'upsert', ?1, 0 FROM sektor_pages"),
    q("SELECT 'blog:' || slug, 'upsert', ?1, 0 FROM sektor_blog_posts"),
    q("SELECT 'memory:' || id, 'upsert', ?1, 0 FROM sektor_memory WHERE status = 'active'"),
    q("SELECT 'np:' || id, 'upsert', ?1, 0 FROM sektor_np_items"),
    q("SELECT 'sector:' || module_slug || '/' || id, 'upsert', ?1, 0 FROM sektor_module_records WHERE module_slug <> 'lead-forms' LIMIT 5000"),
    q("SELECT 'chat:' || id, 'upsert', ?1, 0 FROM sektor_operator_sessions WHERE json_array_length(messages) > 0"),
    q("SELECT 'docs:pack', 'upsert', ?1, 0"),
  ];
}

/**
 * Queues every row changed since the last scan, so every write path (REST, MCP, Operator, CLI) is indexed without each
 * one having to remember. Memory and Next Pass also queue directly, so their changes show up at once.
 */
export async function scanDirty(env: Env): Promise<void> {
  const last = (await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'kb:last_scan'").first<{ value: string }>())?.value ?? "1970-01-01T00:00:00.000Z";
  const at = new Date().toISOString();
  // The next scan starts 15 s before this one, so a write that commits while this batch runs is still picked up.
  const nextFrom = new Date(Date.now() - 15_000).toISOString();
  const q = (select: string) => env.DB.prepare(`INSERT OR IGNORE INTO sektor_index_queue (chunk_ref, op, queued_at, attempts) ${select}`).bind(at, last);
  await env.DB.batch([
    q("SELECT 'page:' || slug, 'upsert', ?1, 0 FROM sektor_pages WHERE updated_at > ?2"),
    q("SELECT 'blog:' || slug, 'upsert', ?1, 0 FROM sektor_blog_posts WHERE updated_at > ?2"),
    q("SELECT 'sector:' || module_slug || '/' || id, 'upsert', ?1, 0 FROM sektor_module_records WHERE updated_at > ?2 AND module_slug <> 'lead-forms'"),
    q("SELECT 'chat:' || id, 'upsert', ?1, 0 FROM sektor_operator_sessions WHERE updated_at > ?2"),
    q("SELECT 'np:' || id, 'upsert', ?1, 0 FROM sektor_np_items WHERE updated_at > ?2"),
    env.DB.prepare("INSERT INTO sektor_meta (key, value) VALUES ('kb:last_scan', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(nextFrom),
  ]);
}

/** Queues deletes for chunks whose source row is gone. A full anti-join, so only the hourly cron runs it. */
export async function sweepOrphans(env: Env): Promise<void> {
  const at = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(`INSERT OR IGNORE INTO sektor_index_queue (chunk_ref, op, queued_at, attempts)
      SELECT DISTINCT source || ':' || source_id, 'delete', ?1, 0 FROM sektor_kb_chunks c WHERE
        (source = 'page' AND NOT EXISTS (SELECT 1 FROM sektor_pages WHERE slug = c.source_id)) OR
        (source = 'blog' AND NOT EXISTS (SELECT 1 FROM sektor_blog_posts WHERE slug = c.source_id)) OR
        (source = 'chat' AND NOT EXISTS (SELECT 1 FROM sektor_operator_sessions WHERE id = c.source_id)) OR
        (source = 'memory' AND NOT EXISTS (SELECT 1 FROM sektor_memory WHERE id = c.source_id AND status = 'active')) OR
        (source = 'np' AND NOT EXISTS (SELECT 1 FROM sektor_np_items WHERE id = c.source_id)) OR
        (source = 'sector' AND NOT EXISTS (SELECT 1 FROM sektor_module_records WHERE module_slug || '/' || id = c.source_id))
      LIMIT 200`).bind(at),
  ]);
}
