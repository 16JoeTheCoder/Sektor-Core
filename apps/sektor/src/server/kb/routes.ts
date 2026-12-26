/** v2.4.0 knowledge routes: search, auto-context for agent turns, status, rebuild and vector settings. */
import { kbBindings } from "./bindings";
import type { Hono } from "hono";
import { canDo, kbContextSchema, kbSearchSchema, type KbSource, type KbStatus } from "@sektor/core";
import { rows } from "../db";
import { ApiException, readBody, reply, type AppEnv, type Principal } from "../http";
import { DEFAULT_EMBED_MODEL, drainQueue, meterGet, dayKey, monthKey, vectorBackend } from "./index";
import { queueFullIndexStatements } from "./queue";
import { searchKnowledge } from "./search";
import { envFlag, envString } from "../secrets";

const must = (decision: { ok: boolean; reason?: string }) => {
  if (!decision.ok) throw new ApiException("FORBIDDEN", decision.reason ?? "Not allowed.");
};

/** Code is never indexed: for maintainers in GitHub mode, `recall` adds live repo search results instead. */
export function stripCode(sources: KbSource[] | undefined): KbSource[] | undefined {
  return sources?.filter((s) => s !== "code");
}

export async function kbStatus(env: Env): Promise<KbStatus> {
  const [counts, vectorized, queued, meta] = await env.DB.batch([
    env.DB.prepare("SELECT source, COUNT(*) AS n FROM sektor_kb_chunks GROUP BY source"),
    env.DB.prepare("SELECT COUNT(*) AS n FROM sektor_kb_chunks WHERE vectorized = 1"),
    env.DB.prepare("SELECT COUNT(*) AS n FROM sektor_index_queue WHERE attempts < 5"),
    env.DB.prepare("SELECT key, value FROM sektor_meta WHERE key IN ('kb:last_run', 'kb:vectors', 'kb:enabled')"),
  ]);
  const metaMap = new Map(rows<{ key: string; value: string }>(meta).map((row) => [row.key, row.value]));
  const backend = await vectorBackend(env);
  const mock = envFlag(env, "SEKTOR_MOCK_AI");
  return {
    enabled: metaMap.get("kb:enabled") !== "0",
    mode: backend ? "hybrid" : "keyword",
    vectorsBound: mock || Boolean(kbBindings(env).AI && kbBindings(env).VECTORS),
    model: backend?.model ?? (envString(env, "SEKTOR_EMBED_MODEL") ?? DEFAULT_EMBED_MODEL),
    dims: backend?.mock ? 64 : 768,
    chunks: Object.fromEntries(rows<{ source: KbSource; n: number }>(counts).map((row) => [row.source, row.n])),
    vectorized: rows<{ n: number }>(vectorized)[0]?.n ?? 0,
    queued: rows<{ n: number }>(queued)[0]?.n ?? 0,
    lastRunAt: metaMap.get("kb:last_run") ?? null,
    neuronsToday: await meterGet(env, dayKey("kb:neurons")),
    queriedDimsMonth: await meterGet(env, monthKey("kb:qdims")),
  };
}

export function registerKnowledge(app: Hono<AppEnv>): void {
  app.post("/api/kb/search", async (c) => {
    const principal: Principal = c.get("principal");
    must(canDo(principal, "kb.read"));
    const body = await readBody(c, kbSearchSchema, 8192);
    const result = await searchKnowledge(c.env, principal, { query: body.query, sources: stripCode(body.sources), k: body.k ?? 8 });
    return reply(c, "POST /api/kb/search", result);
  });

  app.post("/api/kb/context", async (c) => {
    const principal: Principal = c.get("principal");
    must(canDo(principal, "kb.read"));
    const body = await readBody(c, kbContextSchema, 32_768);
    const budget = body.budgetTokens ?? 1500;
    const result = await searchKnowledge(c.env, principal, { query: body.query, k: 6, budgetTokens: budget, focus: body.focus, pinnedTags: body.pinned });
    const tokens = result.hits.reduce((sum, hit) => sum + hit.tokens, 0);
    return reply(c, "POST /api/kb/context", { hits: result.hits, tokens, mode: result.mode, tainted: result.hits.some((hit) => hit.untrusted) });
  });

  app.get("/api/kb/status", async (c) => reply(c, "GET /api/kb/status", await kbStatus(c.env)));

  app.post("/api/kb/rebuild", async (c) => {
    must(canDo(c.get("principal"), "kb.admin"));
    const at = new Date().toISOString();
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE sektor_kb_chunks SET hash = ''"),
      c.env.DB.prepare("UPDATE sektor_kb_chunks SET vectorized = 0"),
      ...queueFullIndexStatements(c.env, at),
    ]);
    const queued = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM sektor_index_queue").first<{ n: number }>();
    c.set("audit", { action: "kb.rebuild", target: "kb" });
    return reply(c, "POST /api/kb/rebuild", { queued: queued?.n ?? 0 });
  });

  app.post("/api/kb/drain", async (c) => {
    const principal = c.get("principal");
    if (principal.role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot run the indexer.");
    return reply(c, "POST /api/kb/drain", await drainQueue(c.env, principal.role === "owner" ? 40 : 12));
  });

  app.put("/api/kb/settings", async (c) => {
    must(canDo(c.get("principal"), "kb.admin"));
    const body = (await c.req.json().catch(() => ({}))) as { vectors?: unknown };
    if (typeof body.vectors === "boolean") {
      if (body.vectors && !envFlag(c.env, "SEKTOR_MOCK_AI") && !(kbBindings(c.env).AI && kbBindings(c.env).VECTORS)) {
        throw new ApiException("BAD_REQUEST", "Vectors need the AI and VECTORS bindings. Add them (Settings → Knowledge shows the steps), deploy, then turn this on.");
      }
      await c.env.DB.batch([
        c.env.DB.prepare("INSERT INTO sektor_meta (key, value) VALUES ('kb:vectors', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(body.vectors ? "1" : "0"),
        c.env.DB.prepare("UPDATE sektor_kb_chunks SET vectorized = 0"),
      ]);
      c.set("audit", { action: "kb.vectors", target: "kb", keys: body });
    }
    return reply(c, "PUT /api/kb/settings", await kbStatus(c.env));
  });
}
