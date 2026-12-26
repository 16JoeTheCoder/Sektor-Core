/**
 * v2.4.0 knowledge indexer. Turns one queued ref into chunks, writes chunks + FTS rows in one D1 batch, and embeds
 * changed chunks into Vectorize when vectors are on. Unchanged text (same hash) is never re-embedded.
 */
import { kbBindings, type SektorAiBinding, type SektorVectorsBinding } from "./bindings";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import {
  chunkHash, chunkMarkdown, estimateChunkTokens, flattenForIndex, kbTag, markdownToText, redactSecrets, windowText,
  type KbSource, type SectionInstance,
} from "@sektor/core";
// A copy of the root AGENT_CAPABILITIES.md inside a core path, so template sites that lack the root file still build.
import docsPack from "./docs-pack.md?raw";
import { now, rows } from "../db";
import { envFlag, envString } from "../secrets";
import { parseKbRef, queueFullIndexStatements, scanDirty, sweepOrphans } from "./queue";

/** Sources whose chunks also get a vector. Records and code stay keyword-only to save the Vectorize budget. */
export const VECTOR_SOURCES: ReadonlySet<KbSource> = new Set(["memory", "np", "page", "blog", "docs", "chat"]);
export const NOT_INDEXED_MODULES: ReadonlySet<string> = new Set(["lead-forms"]);
/** Vectorize ids are at most 64 bytes, so vectors use a hash of the chunk id. */
export const vectorId = async (chunkId: string) => (await chunkHash(`vec|${chunkId}`)).slice(0, 32);
/** Removes vectors for chunks that are gone (forgotten notes, deleted users). Never throws. */
export async function deleteVectors(env: Env, chunkIds: string[]): Promise<void> {
  if (!chunkIds.length) return;
  const backend = await vectorBackend(env).catch(() => null);
  if (backend) await backend.vectors.deleteByIds(await Promise.all(chunkIds.map(vectorId))).catch(() => {});
}
export const DEFAULT_EMBED_MODEL = "@cf/google/embeddinggemma-2";
const MAX_VECTORS = 5000;
const NEURON_CAP = 8000;

interface Chunk { key: string; title: string; text: string; scope: string; author: string | null; untrusted: boolean; tag: string }

/* ---------------------------- source loaders ---------------------------- */

async function loadChunks(env: Env, source: KbSource, id: string): Promise<Chunk[] | null> {
  switch (source) {
    case "page": {
      const row = await env.DB.prepare("SELECT slug, title, draft_sections, seo FROM sektor_pages WHERE slug = ?1").bind(id).first<{ slug: string; title: string; draft_sections: string; seo: string }>();
      if (!row) return null;
      const out: Chunk[] = [];
      const seo = safeJson<{ title?: string; description?: string }>(row.seo, {});
      const head = [row.title, seo.title, seo.description].filter(Boolean).join("\n");
      if (head) out.push({ key: "seo", title: `${row.title} (page /${row.slug === "home" ? "" : row.slug})`, text: head, scope: "org", author: null, untrusted: false, tag: kbTag("page", row.slug) });
      for (const section of safeJson<SectionInstance[]>(row.draft_sections, [])) {
        const text = flattenForIndex(section.props).join("\n");
        windowText(text).forEach((window, index) => out.push({
          key: `${section.id}.${index}`, title: `${row.title} › ${section.type} ${section.id}`, text: window, scope: "org", author: null, untrusted: false,
          tag: kbTag("page", `${row.slug}#${section.id}`),
        }));
      }
      return out;
    }
    case "blog": {
      const row = await env.DB.prepare("SELECT slug, title, excerpt, body, author FROM sektor_blog_posts WHERE slug = ?1").bind(id).first<{ slug: string; title: string; excerpt: string; body: string; author: string }>();
      if (!row) return null;
      return chunkMarkdown(`${row.excerpt}\n\n${row.body}`, row.title).map((chunk, index) => ({
        key: chunk.key, title: chunk.title, text: chunk.text, scope: "org", author: row.author, untrusted: false, tag: kbTag("blog", `${row.slug}#${index}`),
      }));
    }
    case "memory": {
      const row = await env.DB.prepare("SELECT m.id, m.scope_key, m.title, m.body, m.status, m.source, u.name AS author FROM sektor_memory m LEFT JOIN sektor_users u ON u.id = m.author_id WHERE m.id = ?1")
        .bind(id).first<{ id: string; scope_key: string; title: string; body: string; status: string; source: string; author: string | null }>();
      if (!row || row.status !== "active") return null;
      return [{ key: "0", title: `Memory: ${row.title}`, text: row.body, scope: row.scope_key, author: row.author, untrusted: false, tag: kbTag("memory", row.id) }];
    }
    case "np": {
      const row = await env.DB.prepare("SELECT i.id, i.title, i.body, i.proposed_fix, i.status, i.untrusted, i.area, u.name AS author FROM sektor_np_items i LEFT JOIN sektor_users u ON u.id = i.author_id WHERE i.id = ?1")
        .bind(id).first<{ id: string; title: string; body: string; proposed_fix: string; status: string; untrusted: number; area: string; author: string | null }>();
      if (!row) return null;
      const comments = rows<{ body: string; untrusted: number }>(await env.DB.prepare("SELECT body, untrusted FROM sektor_np_comments WHERE item_id = ?1 AND private = 0 ORDER BY created_at LIMIT 20").bind(id).all());
      const text = [`Status: ${row.status}${row.area ? ` · Area: ${row.area}` : ""}`, row.body, row.proposed_fix ? `Proposed fix: ${row.proposed_fix}` : "", ...comments.map((c) => `Comment: ${c.body}`)]
        .filter(Boolean).join("\n");
      // One untrusted comment makes the whole chunk untrusted: it is all read as one passage.
      const untrusted = row.untrusted === 1 || comments.some((c) => c.untrusted === 1);
      return windowText(redactSecrets(text)).map((window, index) => ({
        key: String(index), title: `${row.id} ${row.title}`, text: window, scope: "org", author: row.author, untrusted, tag: kbTag("np", row.id),
      }));
    }
    case "sector": {
      const [moduleSlug, recordId] = id.split("/");
      if (!moduleSlug || !recordId) return null;
      // Lead-form rows are visitors' personal data and public input: never indexed.
      if (NOT_INDEXED_MODULES.has(moduleSlug)) return null;
      const row = await env.DB.prepare("SELECT r.id, r.data, m.label FROM sektor_module_records r JOIN sektor_modules m ON m.slug = r.module_slug WHERE r.id = ?1 AND r.module_slug = ?2")
        .bind(recordId, moduleSlug).first<{ id: string; data: string; label: string }>();
      if (!row) return null;
      const data = safeJson<Record<string, unknown>>(row.data, {});
      const name = typeof data.name === "string" ? data.name : typeof data.title === "string" ? data.title : row.id;
      const text = flattenForIndex(data).join("\n").slice(0, 2400);
      return text ? [{ key: "0", title: `${row.label}: ${name}`, text, scope: "org", author: null, untrusted: false, tag: kbTag("sector", `${moduleSlug}/${row.id}`) }] : [];
    }
    case "chat": {
      const row = await env.DB.prepare("SELECT id, title, summary, messages, created_by FROM sektor_operator_sessions WHERE id = ?1")
        .bind(id).first<{ id: string; title: string; summary: string; messages: string; created_by: string }>();
      if (!row) return null;
      const messages = safeJson<{ role: string; text?: string }[]>(row.messages, [])
        .filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.text === "string" && m.text.trim())
        .map((m) => `${m.role === "user" ? "User" : "Agent"}: ${m.text!.trim().slice(0, 600)}`);
      const body = [row.summary ? `Summary: ${row.summary}` : "", ...messages].filter(Boolean).join("\n").slice(-6000);
      if (!body) return [];
      return windowText(redactSecrets(body)).map((window, index) => ({
        key: String(index), title: `Past chat: ${row.title}`, text: window, scope: `user:${row.created_by}`, author: null, untrusted: false, tag: kbTag("chat", row.id),
      }));
    }
    case "docs": {
      return chunkMarkdown(docsPack, "Sektor docs").map((chunk, index) => ({
        key: chunk.key, title: chunk.title, text: chunk.text, scope: "org", author: "Sektor", untrusted: false, tag: kbTag("docs", `agent-capabilities#${index}`),
      }));
    }
    case "code":
      return null;
  }
}

function safeJson<T>(text: string, fallback: T): T {
  try { return JSON.parse(text) as T; } catch { return fallback; }
}

/* ---------------------------- embeddings ---------------------------- */

/** Deterministic 64-dim bag-of-words vector for tests (SEKTOR_MOCK_AI=1). Cosine similarity still ranks shared words. */
export function mockEmbedding(text: string): number[] {
  const vec = new Array<number>(64).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    let h = 2166136261;
    for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
    vec[(h >>> 0) % 64]! += 1;
  }
  const norm = Math.hypot(...vec) || 1;
  return vec.map((v) => v / norm);
}

/** In-isolate vector store used only with SEKTOR_MOCK_AI=1. */
const mockStore = new Map<string, { values: number[]; metadata: Record<string, string> }>();
export const mockVectors: SektorVectorsBinding = {
  async upsert(vectors) { for (const v of vectors) mockStore.set(v.id, { values: v.values, metadata: v.metadata ?? {} }); return { count: vectors.length }; },
  async deleteByIds(ids) { for (const id of ids) mockStore.delete(id); return { count: ids.length }; },
  async query(vector, options) {
    const allowed = (options.filter?.scope_key as { $in?: string[] } | undefined)?.$in;
    const matches = [...mockStore.entries()]
      .filter(([, v]) => !allowed || allowed.includes(v.metadata.scope_key ?? ""))
      .map(([id, v]) => ({ id, score: v.values.reduce((sum, x, i) => sum + x * (vector[i] ?? 0), 0) }))
      .sort((a, b) => b.score - a.score).slice(0, options.topK);
    return { matches };
  },
};

export interface VectorBackend { ai: SektorAiBinding | null; vectors: SektorVectorsBinding; model: string; mock: boolean }

/** Vectors are on only when both bindings exist (or in mock mode) and the owner turned them on. */
export async function vectorBackend(env: Env): Promise<VectorBackend | null> {
  const mock = envFlag(env, "SEKTOR_MOCK_AI");
  const on = await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'kb:vectors'").first<{ value: string }>();
  if (on?.value !== "1") return null;
  if (mock) return { ai: null, vectors: mockVectors, model: "mock-64", mock: true };
  const { AI, VECTORS } = kbBindings(env);
  if (!AI || !VECTORS) return null;
  return { ai: AI, vectors: VECTORS, model: envString(env, "SEKTOR_EMBED_MODEL") ?? DEFAULT_EMBED_MODEL, mock: false };
}

export async function embed(backend: VectorBackend, texts: string[]): Promise<number[][]> {
  if (backend.mock || !backend.ai) return texts.map(mockEmbedding);
  const result = (await backend.ai.run(backend.model, { text: texts })) as { data?: number[][] };
  if (!Array.isArray(result.data) || result.data.length !== texts.length) throw new Error("Embedding call returned no vectors.");
  return result.data;
}

/** Rough neuron cost: tokens × the model's rate (EmbeddingGemma ≈ 154 per million tokens, bge-m3 1,075). */
const neuronsFor = (model: string, tokens: number) => Math.ceil((tokens / 1_000_000) * (/bge-m3|qwen3/.test(model) ? 1075 : 154));

async function meterAdd(env: Env, key: string, amount: number): Promise<number> {
  const row = await env.DB.prepare(`INSERT INTO sektor_meta (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + ?2 AS TEXT) RETURNING CAST(value AS INTEGER) AS v`)
    .bind(key, String(amount)).first<{ v: number }>();
  return row?.v ?? amount;
}
export const dayKey = (prefix: string) => `${prefix}:${new Date().toISOString().slice(0, 10)}`;
export const monthKey = (prefix: string) => `${prefix}:${new Date().toISOString().slice(0, 7)}`;
export async function meterGet(env: Env, key: string): Promise<number> {
  const row = await env.DB.prepare("SELECT CAST(value AS INTEGER) AS v FROM sektor_meta WHERE key = ?1").bind(key).first<{ v: number }>();
  return row?.v ?? 0;
}
export const recordQueriedDims = (env: Env, dims: number) => meterAdd(env, monthKey("kb:qdims"), dims);
export const recordNeurons = (env: Env, n: number) => meterAdd(env, dayKey("kb:neurons"), n);

/* ---------------------------- indexing ---------------------------- */

/** Indexes one ref. Returns how many chunks it holds now. Throws only on storage errors. */
export async function indexRef(env: Env, ref: string, op: "upsert" | "delete" = "upsert"): Promise<number> {
  const parsed = parseKbRef(ref);
  if (!parsed) return 0;
  const { source, id } = parsed;
  const prefix = `${source}:${id}#`;
  const existing = rows<{ id: string; hash: string }>(await env.DB.prepare("SELECT id, hash FROM sektor_kb_chunks WHERE source = ?1 AND source_id = ?2").bind(source, id).all());
  const chunks = op === "delete" ? null : await loadChunks(env, source, id);
  const wanted = new Map<string, Chunk & { hash: string }>();
  for (const chunk of chunks ?? []) {
    if (!chunk.text.trim()) continue;
    wanted.set(`${prefix}${chunk.key}`, { ...chunk, text: redactSecrets(chunk.text), hash: await chunkHash(`${chunk.scope}|${chunk.title}|${chunk.text}`) });
  }
  const statements: D1PreparedStatement[] = [];
  const removed: string[] = [];
  for (const row of existing) {
    if (!wanted.has(row.id)) {
      removed.push(row.id);
      statements.push(env.DB.prepare("DELETE FROM sektor_kb_fts WHERE chunk_id = ?1").bind(row.id), env.DB.prepare("DELETE FROM sektor_kb_chunks WHERE id = ?1").bind(row.id));
    }
  }
  const at = now();
  const known = new Map(existing.map((row) => [row.id, row.hash]));
  for (const [chunkId, chunk] of wanted) {
    if (known.get(chunkId) === chunk.hash) continue;
    statements.push(
      env.DB.prepare(`INSERT INTO sektor_kb_chunks (id, source, source_id, scope_key, title, text, tag, hash, tokens, author, untrusted, vectorized, updated_at, vec_id)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 0, ?12, ?13)
        ON CONFLICT (id) DO UPDATE SET scope_key = excluded.scope_key, title = excluded.title, text = excluded.text, tag = excluded.tag, hash = excluded.hash,
          tokens = excluded.tokens, author = excluded.author, untrusted = excluded.untrusted, vectorized = 0, updated_at = excluded.updated_at`)
        .bind(chunkId, source, id, chunk.scope, chunk.title.slice(0, 300), chunk.text, chunk.tag, chunk.hash, estimateChunkTokens(chunk.text), chunk.author, chunk.untrusted ? 1 : 0, at, await vectorId(chunkId)),
      env.DB.prepare("DELETE FROM sektor_kb_fts WHERE chunk_id = ?1").bind(chunkId),
      env.DB.prepare("INSERT INTO sektor_kb_fts (chunk_id, title, text) VALUES (?1, ?2, ?3)").bind(chunkId, chunk.title, chunk.text),
    );
  }
  statements.push(env.DB.prepare("DELETE FROM sektor_index_queue WHERE chunk_ref = ?1").bind(ref));
  for (let i = 0; i < statements.length; i += 90) await env.DB.batch(statements.slice(i, i + 90));
  await deleteVectors(env, removed);
  return wanted.size;
}

/** Embeds up to `limit` chunks that are not vectorized yet. Returns how many were embedded. */
export async function embedPending(env: Env, limit = 32): Promise<number> {
  const backend = await vectorBackend(env);
  if (!backend) return 0;
  if (!backend.mock && (await meterGet(env, dayKey("kb:neurons"))) >= NEURON_CAP) return 0;
  const vectorized = await env.DB.prepare("SELECT COUNT(*) AS n FROM sektor_kb_chunks WHERE vectorized = 1").first<{ n: number }>();
  const room = MAX_VECTORS - (vectorized?.n ?? 0);
  if (room <= 0) return 0;
  const sources = [...VECTOR_SOURCES].map((s) => `'${s}'`).join(",");
  const pending = rows<{ id: string; vec_id: string; title: string; text: string; scope_key: string; source: string; tokens: number }>(
    await env.DB.prepare(`SELECT id, vec_id, title, text, scope_key, source, tokens FROM sektor_kb_chunks WHERE vectorized = 0 AND source IN (${sources}) ORDER BY updated_at LIMIT ?1`).bind(Math.min(limit, room)).all(),
  );
  if (pending.length === 0) return 0;
  const values = await embed(backend, pending.map((chunk) => `${chunk.title}\n${chunk.text}`));
  await backend.vectors.upsert(pending.map((chunk, i) => ({ id: chunk.vec_id, values: values[i]!, metadata: { scope_key: chunk.scope_key, source: chunk.source } })));
  await env.DB.batch(pending.map((chunk) => env.DB.prepare("UPDATE sektor_kb_chunks SET vectorized = 1 WHERE id = ?1").bind(chunk.id)));
  if (!backend.mock) await recordNeurons(env, neuronsFor(backend.model, pending.reduce((sum, chunk) => sum + chunk.tokens, 0)));
  return pending.length;
}

/** Drains up to `maxRefs` queued refs and embeds what changed. Called inline after saves (small) and by the hourly cron. */
/**
 * `wrangler d1 export` refuses databases with virtual tables, so an owner may drop sektor_kb_fts before a raw export.
 * The next drain recreates it and re-indexes everything; search answers keyword-empty until then.
 */
async function ensureFts(env: Env): Promise<void> {
  const found = await env.DB.prepare("SELECT 1 AS ok FROM sqlite_master WHERE name = 'sektor_kb_fts'").first();
  if (found) return;
  await env.DB.batch([
    env.DB.prepare("CREATE VIRTUAL TABLE IF NOT EXISTS sektor_kb_fts USING fts5(chunk_id UNINDEXED, title, text, tokenize = 'unicode61 remove_diacritics 2')"),
    env.DB.prepare("DELETE FROM sektor_kb_chunks"),
    ...queueFullIndexStatements(env, now()),
  ]);
}

export async function drainQueue(env: Env, maxRefs = 24, opts: { sweep?: boolean } = {}): Promise<{ processed: number; remaining: number }> {
  await ensureFts(env);
  await scanDirty(env);
  if (opts.sweep) await sweepOrphans(env);
  const queued = rows<{ chunk_ref: string; op: "upsert" | "delete"; attempts: number }>(
    await env.DB.prepare("SELECT chunk_ref, op, attempts FROM sektor_index_queue WHERE attempts < 5 ORDER BY queued_at LIMIT ?1").bind(maxRefs).all(),
  );
  let processed = 0;
  for (const item of queued) {
    try {
      await indexRef(env, item.chunk_ref, item.op);
      processed++;
    } catch (error) {
      console.error("kb index", item.chunk_ref, error);
      await env.DB.prepare("UPDATE sektor_index_queue SET attempts = attempts + 1 WHERE chunk_ref = ?1").bind(item.chunk_ref).run();
    }
  }
  try { await embedPending(env); } catch (error) { console.error("kb embed", error); }
  await env.DB.prepare("INSERT INTO sektor_meta (key, value) VALUES ('kb:last_run', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(now()).run();
  const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM sektor_index_queue WHERE attempts < 5").first<{ n: number }>();
  return { processed, remaining: left?.n ?? 0 };
}

export { markdownToText };
