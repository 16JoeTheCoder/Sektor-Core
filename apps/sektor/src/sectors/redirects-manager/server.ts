/**
 * Tier 2 Code Sector: Redirects Manager. Edge 301/302 redirects that run before Astro, with hit counters.
 * The enabled rule set is cached in KV and refreshed on every change, so uninstalled sites pay one KV read.
 */
import type { Hono, MiddlewareHandler } from "hono";
import { defineCodeSectorServer, redirectRuleInputSchema, type RedirectRule } from "@sektor/core";
import { ensureReady } from "../../server/bootstrap";
import { newId, now, rows } from "../../server/db";
import { ApiException, defer, notFound, readBody, reply, type AppEnv } from "../../server/http";
import type { CodeSectorServerHelpers } from "../../server/sectors";

const BASE = "/api/sectors/redirects-manager";
const CACHE_KEY = "sektor:redirects:v1";
/** Paths Sektor itself owns are never redirected. */
const RESERVED = /^\/(?:api|admin|mcp|media|_sektor|_astro|preview|llms(?:-full)?\.txt)(?:\/|$)/;

interface RuleRow { id: string; from_path: string; to_url: string; status: number; enabled: number; hits: number; last_hit_at: string | null; created_at: string; updated_at: string }
const toRule = (row: RuleRow): RedirectRule => ({
  id: row.id, from: row.from_path, to: row.to_url, status: row.status === 302 ? 302 : 301, enabled: row.enabled === 1, hits: row.hits,
  lastHitAt: row.last_hit_at, createdAt: row.created_at, updatedAt: row.updated_at,
});
type Cached = { active: false } | { active: true; rules: Record<string, { id: string; to: string; status: 301 | 302 }> };

const normalize = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path).toLowerCase();

function checkRule(input: { from: string; to: string }): void {
  if (RESERVED.test(input.from)) throw new ApiException("BAD_REQUEST", `${input.from} belongs to Sektor and cannot be redirected.`);
  const to = input.to.trim();
  // A backslash reads as a slash in browsers, so `/\evil.com` would leave the site.
  const sitePath = /^\/(?![\/\\])[^\s\\]*$/.test(to);
  let https = false;
  try { https = new URL(to).protocol === "https:"; } catch { /* not absolute */ }
  if (!sitePath && !https) throw new ApiException("BAD_REQUEST", "Redirect destinations must be a site path or an https URL.");
  if (sitePath && normalize(to.split(/[?#]/)[0] ?? to) === normalize(input.from)) throw new ApiException("BAD_REQUEST", "A rule cannot redirect a path to itself.");
}

/** 30 s isolate copy in front of KV, so warm public pageviews skip the KV round trip. */
let memo: { fetchedAt: number; value: Cached } | null = null;
const MEMO_MS = 30_000;

export async function refreshRedirectCache(env: Env): Promise<Cached> {
  memo = null;
  const install = await env.DB.prepare("SELECT enabled, archived FROM sektor_sector_installs WHERE slug = 'redirects-manager'").first<{ enabled: number; archived: number }>();
  let value: Cached = { active: false };
  if (install?.enabled === 1 && install.archived === 0) {
    const result = await env.DB.prepare("SELECT id, from_path, to_url, status FROM sektor_redirects WHERE enabled = 1 LIMIT 2000").all<RuleRow>();
    value = { active: true, rules: Object.fromEntries(rows<RuleRow>(result).map((row) => [normalize(row.from_path), { id: row.id, to: row.to_url, status: row.status === 302 ? 302 : 301 }])) };
  }
  await env.KV.put(CACHE_KEY, JSON.stringify(value), { expirationTtl: 3600 }).catch(() => {});
  memo = { fetchedAt: Date.now(), value };
  return value;
}

/** Runs before Astro for GET/HEAD page requests. */
const redirectMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const { pathname } = new URL(c.req.url);
  if ((c.req.method !== "GET" && c.req.method !== "HEAD") || RESERVED.test(pathname)) return next();
  let cached: Cached | null = memo && Date.now() - memo.fetchedAt < MEMO_MS ? memo.value : null;
  if (!cached) {
    try {
      const raw = await c.env.KV.get(CACHE_KEY);
      cached = raw ? (JSON.parse(raw) as Cached) : null;
    } catch { cached = null; }
    if (cached) memo = { fetchedAt: Date.now(), value: cached };
  }
  if (!cached) {
    await ensureReady(c.env);
    cached = await refreshRedirectCache(c.env);
  }
  if (!cached.active) return next();
  const hit = cached.rules[normalize(pathname)];
  if (!hit) return next();
  defer(c, c.env.DB.prepare("UPDATE sektor_redirects SET hits = hits + 1, last_hit_at = ?2 WHERE id = ?1").bind(hit.id, now()).run());
  return c.redirect(hit.to, hit.status);
};

export const redirectsManagerCodeSector = defineCodeSectorServer<Hono<AppEnv>, CodeSectorServerHelpers>({
  slug: "redirects-manager",
  tier: "code",
  description: "Edge 301/302 redirects before Astro renders, with hit counters and enable toggles.",
  registerRoutes(app, helpers) {
    app.use("*", redirectMiddleware);
    const active: MiddlewareHandler<AppEnv> = async (c, next) => {
      if (!(await helpers.getActiveSector(c.env, "redirects-manager"))) throw notFound("The redirects-manager sector");
      await next();
    };
    const guard = [helpers.requireAuth, helpers.audited, active] as const;

    app.get(`${BASE}/rules`, ...guard, async (c) => {
      const result = await c.env.DB.prepare("SELECT * FROM sektor_redirects ORDER BY from_path").all<RuleRow>();
      return reply(c, "GET /api/sectors/redirects-manager/rules", rows<RuleRow>(result).map(toRule));
    });

    app.post(`${BASE}/rules`, ...guard, async (c) => {
      const body = await readBody(c, redirectRuleInputSchema, 8192);
      checkRule(body);
      const exists = await c.env.DB.prepare("SELECT id FROM sektor_redirects WHERE lower(from_path) = ?1").bind(normalize(body.from)).first();
      if (exists) throw new ApiException("CONFLICT", `A rule for ${body.from} already exists.`);
      const id = newId("rdr");
      const at = now();
      await c.env.DB.prepare("INSERT INTO sektor_redirects (id, from_path, to_url, status, enabled, hits, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6, ?6)")
        .bind(id, normalize(body.from), body.to.trim(), body.status, body.enabled ? 1 : 0, at).run();
      await refreshRedirectCache(c.env);
      c.set("audit", { action: "redirect.create", target: `redirect:${id}`, keys: body });
      const row = await c.env.DB.prepare("SELECT * FROM sektor_redirects WHERE id = ?1").bind(id).first<RuleRow>();
      return reply(c, "POST /api/sectors/redirects-manager/rules", toRule(row!), 201);
    });

    app.put(`${BASE}/rules/:id`, ...guard, async (c) => {
      const body = await readBody(c, redirectRuleInputSchema.partial(), 8192);
      const row = await c.env.DB.prepare("SELECT * FROM sektor_redirects WHERE id = ?1").bind(c.req.param("id")).first<RuleRow>();
      if (!row) throw notFound("The redirect");
      const next = { from: body.from ?? row.from_path, to: body.to ?? row.to_url, status: body.status ?? row.status, enabled: body.enabled ?? row.enabled === 1 };
      checkRule(next);
      await c.env.DB.prepare("UPDATE sektor_redirects SET from_path = ?2, to_url = ?3, status = ?4, enabled = ?5, updated_at = ?6 WHERE id = ?1")
        .bind(row.id, normalize(next.from), next.to.trim(), next.status, next.enabled ? 1 : 0, now()).run();
      await refreshRedirectCache(c.env);
      c.set("audit", { action: "redirect.update", target: `redirect:${row.id}`, keys: body });
      const fresh = await c.env.DB.prepare("SELECT * FROM sektor_redirects WHERE id = ?1").bind(row.id).first<RuleRow>();
      return reply(c, "PUT /api/sectors/redirects-manager/rules/:id", toRule(fresh!));
    });

    app.delete(`${BASE}/rules/:id`, ...guard, async (c) => {
      const result = await c.env.DB.prepare("DELETE FROM sektor_redirects WHERE id = ?1").bind(c.req.param("id")).run();
      if (!result.meta.changes) throw notFound("The redirect");
      await refreshRedirectCache(c.env);
      c.set("audit", { action: "redirect.delete", target: `redirect:${c.req.param("id")}` });
      return reply(c, "DELETE /api/sectors/redirects-manager/rules/:id", { deleted: true });
    });
  },
});
