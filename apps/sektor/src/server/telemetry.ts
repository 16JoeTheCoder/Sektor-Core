/** Telemetry intake, repair packets and the sentinel. Noise is dropped before anything is stored. */
import type { Hono } from "hono";
import { z } from "zod";
import {
  compileRepair, fingerprint, isBreakage, isMediaKey, isNoiseEvent, noiseReason, NOISE_PATTERNS, normalizePath, sentinelConfigSchema, telemetryEventSchema,
  type BreakageKind, type RepairPacket, type SentinelConfig, type SentinelState, type TelemetryEvent,
} from "@sektor/core";
import { ensureReady } from "./bootstrap";
import { newId, now, pagePath, parse, rows } from "./db";
import { ApiException, defer, isSameOrigin, notFound, readBody, readJson, reply, type AppEnv } from "./http";

const MAX_OPEN_PACKETS = 200;

interface Intake { config: SentinelConfig; content: Set<string> }

async function loadIntake(env: Env): Promise<Intake> {
  const row = await env.DB.prepare(`SELECT (SELECT value FROM sektor_meta WHERE key = 'sentinel_config') AS config,
    (SELECT json_group_array(slug) FROM sektor_pages) AS pages, (SELECT json_group_array(slug) FROM sektor_blog_posts) AS posts`)
    .first<{ config: string; pages: string; posts: string }>();
  if (!row) throw new ApiException("INTERNAL", "The sentinel settings are missing.");
  return { config: parse(row.config), content: new Set(["/", "/blog", ...parse<string[]>(row.pages).map(pagePath), ...parse<string[]>(row.posts).map((slug) => `/blog/${slug}`)]) };
}

function isRouted(content: Set<string>, path: string): boolean {
  if (content.has(path) || ["/mcp", "/llms.txt", "/llms-full.txt", "/robots.txt", "/sitemap.xml", "/favicon.ico", "/favicon.svg"].includes(path)) return true;
  if (path.startsWith("/media/")) return isMediaKey(path.slice(7));
  return /^\/(?:admin|api|images|preview)(?:\/|$)/.test(path);
}

/**
 * Stores genuine events as daily totals and clusters faults into repair packets. Uses at most four statements.
 * `source` is "public" for events sent by browsers: those may only report server faults on pages that exist.
 */
export async function recordTelemetry(env: Env, events: TelemetryEvent[], source: "server" | "public" = "server"): Promise<{ accepted: number; dropped: number }> {
  if (events.length === 0) return { accepted: 0, dropped: 0 };
  await ensureReady(env);
  const { config, content } = await loadIntake(env);
  const context = { customPatterns: config.customPatterns, isRouted: (path: string) => isRouted(content, path) };
  const totals = new Map<string, { kind: string; key: string; count: number; samples: number[] }>();
  const faults = new Map<string, { id: string; fingerprint: string; kind: BreakageKind; path: string; title: string; brief: string; count: number }>();
  let accepted = 0;
  for (const event of events) {
    if (config.enabled && isNoiseEvent(event, context)) continue;
    const path = normalizePath(event.path);
    if (isBreakage(event.kind)) {
      if (source === "public" && (event.kind === "http_500" || event.kind === "schema_error") && !context.isRouted(path)) continue;
      const key = fingerprint(event);
      const known = faults.get(key);
      if (known) known.count++;
      else faults.set(key, { id: newId("fix"), fingerprint: key, kind: event.kind, path, count: 1, ...compileRepair({ ...event, kind: event.kind }) });
    } else {
      // Views count only for real pages, so a crawler cannot create unlimited rows.
      if (event.kind !== "http_404" && !content.has(path)) continue;
      const key = event.kind === "http_404" ? "all" : path;
      const entry = totals.get(`${event.kind} ${key}`) ?? { kind: event.kind, key, count: 0, samples: [] };
      entry.count++;
      if (event.ms !== undefined) entry.samples.push(Math.round(event.ms));
      totals.set(`${event.kind} ${key}`, entry);
    }
    accepted++;
  }
  const dropped = events.length - accepted;
  const at = now();
  const statements = [];
  if (totals.size) statements.push(telemetryStatement(env, [...totals.values()].map((entry) => ({ ...entry, tokens: 0 }))));
  if (faults.size) {
    statements.push(env.DB.prepare(`INSERT INTO sektor_repair_packets (id, fingerprint, kind, path, title, brief, count, status, first_seen, last_seen)
      SELECT value->>'id', value->>'fingerprint', value->>'kind', value->>'path', value->>'title', value->>'brief', value->>'count', 'open', ?2, ?2 FROM json_each(?1)
      WHERE (SELECT COUNT(*) FROM sektor_repair_packets WHERE status = 'open') < ?3 OR EXISTS (SELECT 1 FROM sektor_repair_packets p WHERE p.fingerprint = value->>'fingerprint')
      ON CONFLICT (fingerprint) DO UPDATE SET
        count = CASE status WHEN 'open' THEN count + excluded.count ELSE excluded.count END,
        first_seen = CASE status WHEN 'open' THEN first_seen ELSE excluded.first_seen END,
        brief = excluded.brief, title = excluded.title, last_seen = excluded.last_seen, status = 'open'`)
      .bind(JSON.stringify([...faults.values()]), at, MAX_OPEN_PACKETS));
  }
  if (dropped) statements.push(env.DB.prepare("UPDATE sektor_meta SET value = CAST(value AS INTEGER) + ?1 WHERE key = 'dropped_total'").bind(dropped));
  if (statements.length) await env.DB.batch(statements);
  return { accepted, dropped };
}

/** Adds to today's totals. Seeded rows use a "sample:" key, so real numbers always land in rows of their own. */
export function telemetryStatement(env: Env, entries: { kind: string; key: string; count: number; samples: number[]; tokens: number }[]) {
  return env.DB.prepare(`INSERT INTO sektor_telemetry_events (day, kind, key, count, samples, tokens, sample)
    SELECT ?2, value->>'kind', value->>'key', value->>'count', value->>'samples', value->>'tokens', 0 FROM json_each(?1) WHERE true
    ON CONFLICT (day, kind, key) DO UPDATE SET count = count + excluded.count, tokens = tokens + excluded.tokens,
      samples = (SELECT json_group_array(value) FROM (SELECT value FROM json_each(excluded.samples) UNION ALL SELECT value FROM json_each(sektor_telemetry_events.samples) LIMIT 200))`)
    .bind(JSON.stringify(entries.map((entry) => ({ ...entry, samples: JSON.stringify(entry.samples) }))), now().slice(0, 10));
}

/* ---------------------------- packets ---------------------------- */

interface PacketRow {
  id: string; fingerprint: string; kind: BreakageKind; path: string; title: string; brief: string; count: number; status: RepairPacket["status"]; first_seen: string; last_seen: string;
}

function fixFor(kind: BreakageKind, path: string): RepairPacket["fix"] {
  if (kind === "broken_media" && path.startsWith("/media/")) return { label: "Open media", href: "/admin/media" };
  const post = /^\/blog\/([a-z0-9-]+)$/.exec(path)?.[1];
  if (post) return { label: "Open post", href: `/admin/blog/${post}` };
  if (path === "/") return { label: "Open page", href: "/admin/pages/home" };
  const page = /^\/([a-z0-9-]+)$/.exec(path)?.[1];
  if (page && !["admin", "api", "mcp", "blog"].includes(page)) return { label: "Open page", href: `/admin/pages/${page}` };
  return { label: "Mark as resolved", href: null };
}

export const toPacket = (row: PacketRow): RepairPacket => ({
  id: row.id, kind: row.kind, path: row.path, title: row.title, count: row.count, firstSeen: row.first_seen, lastSeen: row.last_seen, brief: row.brief,
  fix: fixFor(row.kind, row.path), status: row.status,
});

/** Open faults that reached the alert threshold. */
export const OPEN_PACKETS_SQL = `SELECT * FROM sektor_repair_packets WHERE status = 'open'
  AND count >= (SELECT COALESCE(json_extract(value, '$.alertThreshold'), 1) FROM sektor_meta WHERE key = 'sentinel_config') ORDER BY last_seen DESC LIMIT 50`;

export async function sentinelState(env: Env): Promise<SentinelState> {
  const [meta, packets] = await env.DB.batch([
    env.DB.prepare("SELECT key, value FROM sektor_meta WHERE key IN ('sentinel_config', 'dropped_total')"),
    env.DB.prepare(`SELECT * FROM sektor_repair_packets WHERE status = 'resolved'
      OR count >= (SELECT COALESCE(json_extract(value, '$.alertThreshold'), 1) FROM sektor_meta WHERE key = 'sentinel_config') ORDER BY status, last_seen DESC LIMIT 100`),
  ]);
  const values = new Map(rows<{ key: string; value: string }>(meta).map((row) => [row.key, row.value]));
  return {
    config: parse(values.get("sentinel_config") ?? "{}"), packets: rows<PacketRow>(packets).map(toPacket),
    droppedTotal: Number(values.get("dropped_total") ?? 0), builtInPatterns: [...NOISE_PATTERNS],
  };
}

/** Per-isolate ceiling. It keeps a single noisy client from using up the daily write allowance. */
const WINDOW_MS = 60_000;
const WINDOW_LIMIT = 600;
let windowStart = 0;
let windowCount = 0;
function overLimit(events: number): boolean {
  if (Date.now() - windowStart > WINDOW_MS) [windowStart, windowCount] = [Date.now(), 0];
  windowCount += events;
  return windowCount > WINDOW_LIMIT;
}

export function registerTelemetry(app: Hono<AppEnv>): void {
  app.post("/_sektor/telemetry", async (c) => {
    const route = "POST /_sektor/telemetry" as const;
    const body = await readJson(c.req.raw, 32_768).catch(() => null);
    const parsed = z.union([telemetryEventSchema, z.array(telemetryEventSchema).max(20)]).safeParse(body);
    const count = Array.isArray(body) ? body.length : 1;
    if (!parsed.success || isSameOrigin(c.req.raw) === false || overLimit(count)) return reply(c, route, { accepted: 0, dropped: count }, 202);
    return reply(c, route, await recordTelemetry(c.env, [parsed.data].flat(), "public"), 202);
  });
}

export function registerSentinel(app: Hono<AppEnv>): void {
  app.get("/api/agents/sentinel", async (c) => reply(c, "GET /api/agents/sentinel", await sentinelState(c.env)));

  app.post("/api/agents/sentinel", async (c) => {
    const config = await readBody(c, sentinelConfigSchema, 16_384);
    await c.env.DB.prepare("UPDATE sektor_meta SET value = ?1 WHERE key = 'sentinel_config'").bind(JSON.stringify(config)).run();
    c.set("audit", { action: "sentinel.update", target: "sentinel", keys: config });
    return reply(c, "POST /api/agents/sentinel", await sentinelState(c.env));
  });

  app.post("/api/agents/sentinel/purge-noise", async (c) => {
    const { config, content } = await loadIntake(c.env);
    const all = rows<PacketRow>(await c.env.DB.prepare("SELECT * FROM sektor_repair_packets").all());
    const context = { customPatterns: config.customPatterns, isRouted: (path: string) => isRouted(content, path) };
    const noise = all.filter((row) => noiseReason(row.path, context) !== null).map((row) => row.id);
    if (noise.length) await c.env.DB.prepare("DELETE FROM sektor_repair_packets WHERE id IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(noise)).run();
    c.set("audit", { action: "sentinel.purge", target: "sentinel" });
    return reply(c, "POST /api/agents/sentinel/purge-noise", { purged: noise.length });
  });

  app.post("/api/agents/sentinel/:id/resolve", async (c) => {
    const id = c.req.param("id");
    const result = await c.env.DB.prepare("UPDATE sektor_repair_packets SET status = 'resolved' WHERE id = ?1").bind(id).run();
    if (!result.meta.changes) throw notFound("The alert");
    c.set("audit", { action: "sentinel.resolve", target: `alert:${id}` });
    return reply(c, "POST /api/agents/sentinel/:id/resolve", { resolved: true });
  });
}

export const deferTelemetry = (c: Parameters<typeof defer>[0], events: TelemetryEvent[]) => defer(c, recordTelemetry(c.env, events));
