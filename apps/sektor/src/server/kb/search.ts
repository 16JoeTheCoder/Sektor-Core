/**
 * v2.4.0 hybrid retrieval. Permissions filter first (SQL + vector metadata), then BM25 and vector lists are fused by
 * reciprocal rank, boosted, diversified, cut to a token budget and finally re-checked against each chunk's source row.
 */
import {
  canReadScope, diversifyAndBudget, fuseRanks, ftsQuery, KB_AUTO_CONTEXT_TOKENS, readableScopes,
  type AccessPrincipal, type KbHit, type KbSource,
} from "@sektor/core";
import { rows } from "../db";
import { embed, recordQueriedDims, vectorBackend, VECTOR_SOURCES } from "./index";

interface ChunkRow {
  id: string; source: KbSource; source_id: string; scope_key: string; title: string; text: string; tag: string; tokens: number;
  author: string | null; untrusted: number; updated_at: string;
}

export interface SearchOptions { query: string; sources?: KbSource[]; k?: number; budgetTokens?: number; focus?: string; pinnedTags?: string[] }
export interface SearchResult { hits: KbHit[]; mode: "keyword" | "hybrid" }

const COLS = "c.id, c.source, c.source_id, c.scope_key, c.title, c.text, c.tag, c.tokens, c.author, c.untrusted, c.updated_at";

/** Re-reads every chunk's source row and recomputes who may read it now; stale or deleted chunks are dropped. */
async function recheckAgainstSources(env: Env, principal: AccessPrincipal, chunks: ChunkRow[]): Promise<ChunkRow[]> {
  const bySource = new Map<KbSource, Set<string>>();
  for (const chunk of chunks) (bySource.get(chunk.source) ?? bySource.set(chunk.source, new Set()).get(chunk.source)!).add(chunk.source_id);
  const live = new Map<string, string>(); // `${source}:${id}` -> current scope
  const queries: { source: KbSource; sql: string; ids: string[] }[] = [];
  for (const [source, ids] of bySource) {
    const list = [...ids];
    switch (source) {
      case "memory": queries.push({ source, ids: list, sql: "SELECT id, scope_key AS scope FROM sektor_memory WHERE status = 'active' AND (expires_at IS NULL OR expires_at > datetime('now')) AND id IN (SELECT value FROM json_each(?1))" }); break;
      case "np": queries.push({ source, ids: list, sql: "SELECT id, 'org' AS scope FROM sektor_np_items WHERE id IN (SELECT value FROM json_each(?1))" }); break;
      case "page": queries.push({ source, ids: list, sql: "SELECT slug AS id, 'org' AS scope FROM sektor_pages WHERE slug IN (SELECT value FROM json_each(?1))" }); break;
      case "blog": queries.push({ source, ids: list, sql: "SELECT slug AS id, 'org' AS scope FROM sektor_blog_posts WHERE slug IN (SELECT value FROM json_each(?1))" }); break;
      case "chat": queries.push({ source, ids: list, sql: "SELECT id, 'user:' || created_by AS scope FROM sektor_operator_sessions WHERE id IN (SELECT value FROM json_each(?1))" }); break;
      case "sector": queries.push({ source, ids: list, sql: "SELECT module_slug || '/' || id AS id, 'org' AS scope FROM sektor_module_records WHERE module_slug || '/' || id IN (SELECT value FROM json_each(?1))" }); break;
      case "docs": for (const id of list) live.set(`docs:${id}`, "org"); break;
      case "code": break;
    }
  }
  if (queries.length) {
    const results = await env.DB.batch(queries.map((q) => env.DB.prepare(q.sql).bind(JSON.stringify(q.ids))));
    queries.forEach((q, i) => { for (const row of rows<{ id: string; scope: string }>(results[i])) live.set(`${q.source}:${row.id}`, row.scope); });
  }
  return chunks.filter((chunk) => {
    const scope = live.get(`${chunk.source}:${chunk.source_id}`);
    return scope !== undefined && scope === chunk.scope_key && canReadScope(principal, scope);
  });
}

export async function searchKnowledge(env: Env, principal: AccessPrincipal, options: SearchOptions): Promise<SearchResult> {
  const scopes = readableScopes(principal);
  if (scopes.length === 0) return { hits: [], mode: "keyword" };
  const k = options.k ?? 8;
  const sources: KbSource[] | undefined = options.sources?.filter((s) => s !== "code");
  const sourceFilter = sources?.length ? ` AND c.source IN (SELECT value FROM json_each(?3))` : "";
  const match = ftsQuery(options.query);
  const keywordIds: string[] = [];
  const byId = new Map<string, ChunkRow>();
  if (match) {
    const stmt = env.DB.prepare(`SELECT ${COLS} FROM sektor_kb_fts JOIN sektor_kb_chunks c ON c.id = sektor_kb_fts.chunk_id
      WHERE sektor_kb_fts MATCH ?1 AND c.scope_key IN (SELECT value FROM json_each(?2))${sourceFilter} ORDER BY bm25(sektor_kb_fts, 0, 2.0, 1.0) LIMIT 20`);
    const bound = sources?.length ? stmt.bind(match, JSON.stringify(scopes), JSON.stringify(sources)) : stmt.bind(match, JSON.stringify(scopes));
    // A missing FTS table (dropped before a raw D1 export) means no keyword hits until the next drain rebuilds it.
    const found = await bound.all().catch((error: unknown) => { if (String(error).includes("no such table")) return null; throw error; });
    if (found) for (const row of rows<ChunkRow>(found)) { keywordIds.push(row.id); byId.set(row.id, row); }
  }
  let vectorIds: string[] = [];
  let mode: SearchResult["mode"] = "keyword";
  const backend = await vectorBackend(env);
  const wantsVectors = !sources?.length || sources.some((s) => VECTOR_SOURCES.has(s));
  if (backend && wantsVectors) {
    try {
      const [vector] = await embed(backend, [options.query.slice(0, 2000)]);
      const filter: Record<string, unknown> = { scope_key: { $in: scopes } };
      const result = await backend.vectors.query(vector!, { topK: 20, filter, returnMetadata: "none" });
      mode = "hybrid";
      if (!backend.mock) await recordQueriedDims(env, vector!.length);
      const vecIds = result.matches.map((m) => m.id);
      if (vecIds.length) {
        const found = rows<ChunkRow & { vec_id: string }>(await env.DB.prepare(`SELECT ${COLS}, c.vec_id FROM sektor_kb_chunks c WHERE c.vec_id IN (SELECT value FROM json_each(?1)) AND c.scope_key IN (SELECT value FROM json_each(?2))`)
          .bind(JSON.stringify(vecIds), JSON.stringify(scopes)).all());
        const byVec = new Map(found.map((row) => [row.vec_id, row]));
        vectorIds = vecIds.flatMap((v) => { const row = byVec.get(v); if (!row) return []; if (!byId.has(row.id)) byId.set(row.id, row); return [row.id]; });
      }
      if (sources?.length) vectorIds = vectorIds.filter((id) => byId.get(id) && sources.includes(byId.get(id)!.source));
    } catch (error) {
      console.error("kb vector query", error);
    }
  }
  const pinned = new Set(options.pinnedTags ?? []);
  if (pinned.size) {
    const extra = await env.DB.prepare(`SELECT ${COLS} FROM sektor_kb_chunks c WHERE c.tag IN (SELECT value FROM json_each(?1)) AND c.scope_key IN (SELECT value FROM json_each(?2)) LIMIT 16`)
      .bind(JSON.stringify([...pinned]), JSON.stringify(scopes)).all();
    for (const row of rows<ChunkRow>(extra)) byId.set(row.id, row);
  }
  const fused = fuseRanks([keywordIds, vectorIds]);
  for (const row of byId.values()) if (pinned.has(row.tag) && !fused.has(row.id)) fused.set(row.id, 0);
  const focus = options.focus?.replace(/^@page:/, "") ?? "";
  const nowMs = Date.now();
  const scored = [...fused.entries()].map(([id, score]) => {
    const row = byId.get(id)!;
    let boost = 1;
    if (row.source === "memory") boost *= 1.3;
    if (focus && row.tag.includes(focus.split("#")[0] ?? "\u0000")) boost *= 1.2;
    const ageDays = (nowMs - Date.parse(row.updated_at)) / 86_400_000;
    boost *= 1 + Math.max(0, 0.1 * (1 - ageDays / 30));
    if (pinned.has(row.tag)) boost = 100;
    return { row, score: score * boost + (pinned.has(row.tag) ? 1 : 0) };
  }).filter((entry) => entry.row);
  const budget = options.budgetTokens ?? KB_AUTO_CONTEXT_TOKENS * 2;
  const drafts = scored.map(({ row, score }) => ({
    tag: row.tag, source: row.source, sourceId: row.source_id, title: row.title, text: row.text, author: row.author,
    untrusted: row.untrusted === 1, score: Math.round(score * 10_000) / 10_000, tokens: row.tokens, _row: row,
  }));
  const chosen = diversifyAndBudget(drafts, budget, k + 4);
  const allowed = new Set((await recheckAgainstSources(env, principal, chosen.map((hit) => hit._row))).map((row) => row.id));
  const hits: KbHit[] = chosen.filter((hit) => allowed.has(hit._row.id)).slice(0, k).map(({ _row: _ignored, ...hit }) => hit);
  return { hits, mode };
}
