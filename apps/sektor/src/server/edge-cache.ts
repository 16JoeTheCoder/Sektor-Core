/**
 * Edge HTML cache for public Astro pages (Cloudflare `caches.default`). The key carries the normalised URL, the
 * visitor's locale and `content_version`, so every content write retires old entries without a purge.
 * Never cached: non-GET, /api, /admin, /mcp, /media, /_sektor, preview/draft/branch queries, signed-in requests,
 * responses that set a cookie or are not 200 HTML.
 */
import { PREVIEW_PARAM } from "@sektor/core";
import type { MiddlewareHandler } from "hono";
import { readCookie } from "./db";

const SKIP_PATH = /^\/(?:api|admin|mcp|media|_sektor|_astro|preview)(?:\/|$)|^\/llms[^/]*\.txt$/;
const SKIP_PARAMS = [PREVIEW_PARAM, "draft", "branch", "sektor_preview"];
export const EDGE_CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=300";

type EdgeCache = { match(key: Request): Promise<Response | undefined>; put(key: Request, response: Response): Promise<void> };
const edgeCache = (): EdgeCache | null => (globalThis as { caches?: { default?: EdgeCache } }).caches?.default ?? null;

export const edgeHtmlCache: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const cache = edgeCache();
  const url = new URL(c.req.url);
  if (!cache || c.req.method !== "GET" || SKIP_PATH.test(url.pathname) || SKIP_PARAMS.some((name) => url.searchParams.has(name))
    || readCookie(c.req.raw, "sektor_session")) return next();
  const version = await c.env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'content_version'").first<{ value: string }>().catch(() => null);
  if (!version) return next();
  url.searchParams.sort();
  url.hash = "";
  const locale = url.searchParams.get("lang") ?? readCookie(c.req.raw, "sektor_lang") ?? "";
  url.searchParams.set("__sektor_v", `${version.value}.${locale.replace(/[^a-z-]/gi, "").slice(0, 12)}`);
  const key = new Request(url.toString(), { method: "GET" });
  const hit = await cache.match(key).catch(() => undefined);
  if (hit) {
    const response = new Response(hit.body, hit);
    response.headers.set("X-Sektor-Cache", "HIT");
    return response;
  }
  await next();
  const res = c.res;
  if (res.status !== 200 || res.headers.has("Set-Cookie") || !(res.headers.get("Content-Type") ?? "").includes("text/html")) return;
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", EDGE_CACHE_CONTROL);
  headers.set("X-Sektor-Cache", "MISS");
  const [forClient, forCache] = res.body ? res.body.tee() : [null, null];
  c.res = undefined;
  c.res = new Response(forClient, { status: res.status, statusText: res.statusText, headers });
  c.executionCtx.waitUntil(cache.put(key, new Response(forCache, { status: 200, headers })).catch(() => undefined));
};
