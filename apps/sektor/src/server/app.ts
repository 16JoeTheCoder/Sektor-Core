/** Assembles the Sektor API. Anything it does not own falls through to the next middleware. */
import { Hono } from "hono";
import { PREVIEW_PARAM, type CodeSectorServerDef } from "@sektor/core";
import { registerAgents } from "./agents";
import { audited } from "./audit";
import { bootstrapped, registerAuth, registerLogout, registerPublicAuth, requireAuth } from "./auth";
import { registerBlog } from "./blog";
import { ensureReady } from "./bootstrap";
import { registerDashboard } from "./dashboard";
import { now } from "./db";
import { ApiException, errorResponse, toApiException, type AppEnv } from "./http";
import { registerMcp } from "./mcp";
import { registerMedia, registerMediaFiles } from "./media";
import { registerModules } from "./modules";
import { registerPages } from "./pages";
import { registerPublic } from "./public";
import { registerSchemas } from "./schemas";
import { createCodeSectorHelpers, registerPublicSectors, registerSectors } from "./sectors";
import { registerSettings } from "./settings";
import { deferTelemetry, recordTelemetry, registerSentinel, registerTelemetry } from "./telemetry";
import { registerHealth, registerVersions } from "./versions";

export { recordTelemetry };

export interface SektorAppOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  codeSectors?: CodeSectorServerDef<any, any>[];
}

export function createSektorApp(opts?: SektorAppOptions): Hono<{ Bindings: Env }> {
  const api = new Hono<AppEnv>();
  const codeSectors = opts?.codeSectors ?? [];
  const codeSectorSlugs = new Set(codeSectors.map((sector) => sector.slug));

  // Scoped to this sub-app: errors thrown by pages keep their own handling.
  api.onError((error, c) => {
    const problem = toApiException(error);
    if (problem.status === 500) deferTelemetry(c, [{ kind: "http_500", path: new URL(c.req.url).pathname }]);
    return errorResponse(c, problem);
  });

  for (const path of ["/api/*", "/mcp", "/llms.txt", "/llms-full.txt"]) api.use(path, bootstrapped);
  registerMediaFiles(api);
  registerTelemetry(api);
  registerHealth(api);
  registerPublic(api);
  registerPublicSectors(api);
  registerMcp(api);
  registerPublicAuth(api);
  registerLogout(api);

  // Tier 2 Code Sectors register their own public & authenticated routes (authenticated routes use helpers.requireAuth).
  const codeHelpers = createCodeSectorHelpers();
  for (const sector of codeSectors) {
    sector.registerRoutes(api, codeHelpers);
  }

  // Everything below needs a session or an admin:write token.
  api.use("/api/*", requireAuth, audited);
  registerAuth(api);
  registerDashboard(api);
  registerModules(api);
  registerSectors(api, codeSectorSlugs);
  registerVersions(api);
  registerPages(api);
  registerSchemas(api);
  registerMedia(api);
  registerBlog(api);
  registerSettings(api);
  registerAgents(api);
  registerSentinel(api);
  api.all("/api/*", (c) => errorResponse(c, new ApiException("NOT_FOUND", "There is no such endpoint.")));

  const app = new Hono<{ Bindings: Env }>();
  // Draft, branch and live-preview pages must never be indexed or cached, whoever renders them.
  app.use(async (c, next) => {
    await next();
    const { searchParams } = new URL(c.req.url);
    if (searchParams.has("branch") || searchParams.has("draft") || searchParams.has(PREVIEW_PARAM)) {
      c.header("X-Robots-Tag", "noindex, nofollow");
      c.header("Cache-Control", "private, no-store");
    }
  });
  app.route("/", api);
  return app;
}

/** Hourly cleanup: expired sessions, old telemetry and audit rows, and history past its limits. */
export async function maintenance(env: Env): Promise<void> {
  await ensureReady(env);
  const before = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sektor_sessions WHERE expires_at <= ?1").bind(now()),
    env.DB.prepare("DELETE FROM sektor_telemetry_events WHERE day < ?1").bind(before(90).slice(0, 10)),
    env.DB.prepare("DELETE FROM sektor_audit_log WHERE at < ?1").bind(before(90)),
    env.DB.prepare("DELETE FROM sektor_repair_packets WHERE status = 'resolved' AND last_seen < ?1").bind(before(30)),
    env.DB.prepare(`DELETE FROM sektor_page_revisions WHERE (slug, rev) IN (
      SELECT slug, rev FROM (SELECT slug, rev, ROW_NUMBER() OVER (PARTITION BY slug ORDER BY rev DESC) AS place FROM sektor_page_revisions) WHERE place > 50)`),
    env.DB.prepare("DELETE FROM sektor_snapshots WHERE id NOT IN (SELECT id FROM sektor_snapshots ORDER BY created_at DESC LIMIT 1000)"),
  ]);
}
