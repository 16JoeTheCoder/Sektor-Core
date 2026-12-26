import { cf } from "@astrojs/cloudflare/hono";
import { astro } from "astro/hono";
import type { MiddlewareHandler } from "hono";
import { createSektorApp, maintenance, recordTelemetry } from "./server/app";
import { edgeHtmlCache } from "./server/edge-cache";
import { CODE_SECTORS_SERVER } from "./sectors/server-registry";

type AppEnv = { Bindings: Env };

/** Owns /api/*, /mcp, /media/*, /llms*.txt and /_sektor/*. Everything else falls through to Astro. */
const app = createSektorApp({ codeSectors: CODE_SECTORS_SERVER });

app.use(async (c, next) => {
  await next();
  const headers = new Headers(c.res.headers);
  // SAMEORIGIN keeps the admin's live preview iframe working and blocks everyone else.
  headers.set("X-Frame-Options", "SAMEORIGIN");
  headers.set("Content-Security-Policy", "frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (new URL(c.req.url).protocol === "https:") headers.set("Strict-Transport-Security", "max-age=31536000");
  const { status, statusText, body } = c.res;
  c.res = undefined;
  c.res = new Response(body, { status, statusText, headers });
  if (status >= 500) {
    c.executionCtx.waitUntil(recordTelemetry(c.env, [{ kind: "http_500", path: new URL(c.req.url).pathname }]));
  }
});

// Public HTML is served from the edge cache when content_version and locale match (see server/edge-cache.ts).
app.use(edgeHtmlCache);
// The adapters type their context structurally against their own Env; the runtime contract is Hono's.
app.use(cf() as unknown as MiddlewareHandler<AppEnv>);
app.use(astro() as unknown as MiddlewareHandler<AppEnv>);

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(maintenance(env));
  },
} satisfies {
  fetch: typeof app.fetch;
  scheduled(controller: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void>;
};
