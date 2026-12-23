/** Tier 1 (Runtime) & Tier 2 (Code) Stackable Sectors engine and registry. */
import type { Hono, MiddlewareHandler } from "hono";
import bundledRegistry from "../../../../registry/sectors.json";
import {
  APP_VERSION, isSectorCompatible, sectorInstallInputSchema, sectorPatchInputSchema, sectorRegistryDocumentSchema,
  validateSectorManifest, validateWebhookUrl, verifySectorSha256,
  type InstalledSectorState, type ModuleRecord, type PublicSectorData, type SectorCatalogItem,
  type SectorManifest, type SectorRegistryDocument, type SectorTier,
} from "@sektor/core";
import { audited } from "./audit";
import { requireAuth } from "./auth";
import { ensureReady } from "./bootstrap";
import { bumpVersion, newId, now, parse, rows } from "./db";
import { ApiException, notFound, readBody, reply, type AppEnv } from "./http";
import { toRecord } from "./modules";

interface SektorEnvExt {
  SEKTOR_REGISTRY_URL?: string;
}
const DEFAULT_REGISTRY_URL = "https://raw.githubusercontent.com/16JoeTheCoder/Sektor/main/registry/sectors.json";
const registryUrlOf = (env: Env): string => (env as Env & SektorEnvExt).SEKTOR_REGISTRY_URL?.trim() || DEFAULT_REGISTRY_URL;

const REGISTRY_CACHE_KEY = "sektor:registry:v1";
const REGISTRY_TTL_SECONDS = 900; // 15 minutes

interface SectorInstallRow {
  slug: string;
  version: string;
  tier: SectorTier;
  enabled: number;
  pinned: number;
  archived: number;
  manifest: string;
  config: string;
  installed_at: string;
  updated_at: string;
  record_count?: number;
}

const toInstalledState = (row: SectorInstallRow): InstalledSectorState => ({
  slug: row.slug,
  version: row.version,
  tier: row.tier,
  enabled: row.enabled === 1,
  pinned: row.pinned === 1,
  archived: row.archived === 1,
  config: parse<Record<string, unknown>>(row.config),
  installedAt: row.installed_at,
  updatedAt: row.updated_at,
  recordCount: row.record_count ?? 0,
  manifest: parse<SectorManifest>(row.manifest),
});

function parsedBundledRegistry(): SectorRegistryDocument {
  const parsed = sectorRegistryDocumentSchema.safeParse(bundledRegistry);
  if (!parsed.success) {
    throw new ApiException("INTERNAL", "Bundled registry/sectors.json is invalid.");
  }
  return parsed.data;
}

/** Loads the Sector registry from SEKTOR_REGISTRY_URL (KV-cached 15m) with instant bundled fallback. */
export async function loadSectorRegistry(env: Env): Promise<{ source: "remote" | "bundled"; doc: SectorRegistryDocument }> {
  const fallback = parsedBundledRegistry();
  const remoteUrl = registryUrlOf(env);

  const cached = await env.KV.get(REGISTRY_CACHE_KEY).catch(() => null);
  if (cached) {
    try {
      const parsed = sectorRegistryDocumentSchema.safeParse(JSON.parse(cached));
      if (parsed.success) return { source: "remote", doc: parsed.data };
    } catch {
      // Fall through to live fetch
    }
  }

  try {
    const res = await fetch(remoteUrl, {
      headers: { Accept: "application/json", "User-Agent": `Sektor/${APP_VERSION}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { source: "bundled", doc: fallback };
    const json: unknown = await res.json();
    const parsed = sectorRegistryDocumentSchema.safeParse(json);
    if (!parsed.success) return { source: "bundled", doc: fallback };
    await env.KV.put(REGISTRY_CACHE_KEY, JSON.stringify(parsed.data), { expirationTtl: REGISTRY_TTL_SECONDS }).catch(() => {});
    return { source: "remote", doc: parsed.data };
  } catch {
    return { source: "bundled", doc: fallback };
  }
}

export async function listInstalledSectors(env: Env, includeArchived = false): Promise<InstalledSectorState[]> {
  const sql = includeArchived
    ? `SELECT i.*, (SELECT COUNT(*) FROM sektor_module_records r WHERE r.module_slug = i.slug) AS record_count
       FROM sektor_sector_installs i ORDER BY i.pinned DESC, i.installed_at ASC`
    : `SELECT i.*, (SELECT COUNT(*) FROM sektor_module_records r WHERE r.module_slug = i.slug) AS record_count
       FROM sektor_sector_installs i WHERE i.archived = 0 ORDER BY i.pinned DESC, i.installed_at ASC`;
  const result = await env.DB.prepare(sql).all<SectorInstallRow>();
  return rows<SectorInstallRow>(result).map(toInstalledState);
}

export async function getInstalledSector(env: Env, slug: string): Promise<InstalledSectorState | null> {
  const row = await env.DB.prepare(
    `SELECT i.*, (SELECT COUNT(*) FROM sektor_module_records r WHERE r.module_slug = i.slug) AS record_count
     FROM sektor_sector_installs i WHERE i.slug = ?1`,
  ).bind(slug).first<SectorInstallRow>();
  return row ? toInstalledState(row) : null;
}

/** Explicitly deletes the previous content_version L0 brief cache entry in KV (bumpVersion also rotates the key). */
export async function invalidateBriefCache(env: Env): Promise<void> {
  try {
    const row = await env.DB.prepare("SELECT CAST(value AS INTEGER) AS version FROM sektor_meta WHERE key = 'content_version'")
      .first<{ version: number }>();
    if (row && Number.isFinite(row.version)) {
      await Promise.all([
        env.KV.delete(`sektor:brief:${row.version}`).catch(() => {}),
        row.version > 0 ? env.KV.delete(`sektor:brief:${row.version - 1}`).catch(() => {}) : Promise.resolve(),
      ]);
    }
  } catch {
    // Non-fatal; content_version rotation already bypasses stale entries.
  }
}

/** Loads published records for an installed, enabled, publicApi Sector. Safe to call directly from Astro SSR. */
export async function loadPublicSectorData(env: Env, slug: string): Promise<PublicSectorData> {
  await ensureReady(env);
  const row = await env.DB.prepare(
    "SELECT slug, enabled, archived, manifest FROM sektor_sector_installs WHERE slug = ?1",
  ).bind(slug).first<{ slug: string; enabled: number; archived: number; manifest: string }>();

  if (!row || row.enabled !== 1 || row.archived === 1) {
    return { slug, name: slug, installed: false, publicApi: false, records: [] };
  }
  const manifest = parse<SectorManifest>(row.manifest);
  if (manifest.publicApi !== true) {
    return { slug, name: manifest.name, installed: true, publicApi: false, records: [] };
  }
  const result = await env.DB.prepare(
    "SELECT * FROM sektor_module_records WHERE module_slug = ?1 AND status = 'published' ORDER BY updated_at DESC, id LIMIT 200",
  ).bind(slug).all<Parameters<typeof toRecord>[0]>();
  const records: ModuleRecord[] = rows<Parameters<typeof toRecord>[0]>(result).map(toRecord);
  return { slug, name: manifest.name, installed: true, publicApi: true, records };
}

function buildCatalogItem(
  manifest: SectorManifest,
  installedMap: Map<string, InstalledSectorState>,
  codeSectorSlugs: ReadonlySet<string>,
): SectorCatalogItem {
  const state = installedMap.get(manifest.slug) ?? null;
  const activeState = state && !state.archived ? state : null;
  return {
    ...manifest,
    installed: activeState !== null,
    installedState: activeState,
    compatible: isSectorCompatible(APP_VERSION, manifest.sektorCompat),
    codeAvailable: manifest.tier === "runtime" ? true : codeSectorSlugs.has(manifest.slug),
  };
}

/** Helpers passed into Tier 2 Code Sectors via `createSektorApp({ codeSectors })` with zero circular imports. */
export interface CodeSectorServerHelpers {
  requireAuth: MiddlewareHandler<AppEnv>;
  audited: MiddlewareHandler<AppEnv>;
  getActiveSector: (env: Env, slug: string) => Promise<InstalledSectorState | null>;
  bumpVersion: typeof bumpVersion;
  invalidateBriefCache: typeof invalidateBriefCache;
  reply: typeof reply;
  readBody: typeof readBody;
  notFound: typeof notFound;
  newId: typeof newId;
  now: typeof now;
  parse: typeof parse;
  toRecord: typeof toRecord;
  ApiException: typeof ApiException;
}

export function createCodeSectorHelpers(): CodeSectorServerHelpers {
  return {
    requireAuth,
    audited,
    async getActiveSector(env: Env, slug: string): Promise<InstalledSectorState | null> {
      const state = await getInstalledSector(env, slug);
      if (!state || state.archived || !state.enabled) return null;
      return state;
    },
    bumpVersion,
    invalidateBriefCache,
    reply,
    readBody,
    notFound,
    newId,
    now,
    parse,
    toRecord,
    ApiException,
  };
}

function assertSectorConfigSafe(slug: string, config: Record<string, unknown>): void {
  if (JSON.stringify(config).length > 32_768) {
    throw new ApiException("TOO_LARGE", "Sector config can be up to 32 KB.");
  }
  if (slug === "lead-forms" && typeof config.webhookUrl === "string" && config.webhookUrl.trim() !== "") {
    const check = validateWebhookUrl(config.webhookUrl);
    if (!check.ok) throw new ApiException("BAD_REQUEST", check.reason);
  }
}

export function registerPublicSectors(app: Hono<AppEnv>): void {
  app.get("/api/public/sectors/:slug", async (c) => {
    const slug = c.req.param("slug");
    const data = await loadPublicSectorData(c.env, slug);
    if (!data.installed || !data.publicApi) {
      throw notFound(`The public sector "${slug}"`);
    }
    return reply(c, "GET /api/public/sectors/:slug", data);
  });
}

export function registerSectors(app: Hono<AppEnv>, codeSectorSlugs: ReadonlySet<string>): void {
  app.get("/api/sectors/registry", async (c) => {
    const [{ source, doc }, allInstalls] = await Promise.all([
      loadSectorRegistry(c.env),
      listInstalledSectors(c.env, true),
    ]);
    const installedMap = new Map(allInstalls.map((item) => [item.slug, item]));
    const activeInstalled = allInstalls.filter((item) => !item.archived);
    const sectors = doc.sectors.map((manifest) => buildCatalogItem(manifest, installedMap, codeSectorSlugs));
    return reply(c, "GET /api/sectors/registry", {
      source,
      appVersion: APP_VERSION,
      sectors,
      installed: activeInstalled,
    });
  });

  app.get("/api/sectors/registry/:slug", async (c) => {
    const slug = c.req.param("slug");
    const [{ doc }, existing] = await Promise.all([
      loadSectorRegistry(c.env),
      getInstalledSector(c.env, slug),
    ]);
    const manifest = doc.sectors.find((entry) => entry.slug === slug);
    if (!manifest) throw notFound(`The sector "${slug}"`);
    const map = new Map<string, InstalledSectorState>();
    if (existing) map.set(existing.slug, existing);
    return reply(c, "GET /api/sectors/registry/:slug", buildCatalogItem(manifest, map, codeSectorSlugs));
  });

  app.post("/api/sectors/install/:slug", async (c) => {
    const slug = c.req.param("slug");
    const body = await readBody(c, sectorInstallInputSchema, 32_768);
    const [{ doc }, existing] = await Promise.all([
      loadSectorRegistry(c.env),
      getInstalledSector(c.env, slug),
    ]);
    const rawManifest = doc.sectors.find((entry) => entry.slug === slug);
    if (!rawManifest) throw notFound(`The sector "${slug}"`);

    const validated = validateSectorManifest(rawManifest);
    if (!validated.ok) {
      throw new ApiException("VALIDATION", validated.issues[0]?.message ?? "Invalid sector manifest.", validated.issues);
    }
    const manifest = validated.manifest;

    const digestOk = await verifySectorSha256(manifest);
    if (!digestOk) {
      throw new ApiException("VALIDATION", `Sector "${slug}" failed SHA-256 manifest verification.`);
    }
    if (!isSectorCompatible(APP_VERSION, manifest.sektorCompat)) {
      throw new ApiException("CONFLICT", `Sector "${slug}" requires Sektor ${manifest.sektorCompat} (current: ${APP_VERSION}).`);
    }
    if (manifest.tier === "code" && !codeSectorSlugs.has(slug)) {
      throw new ApiException("CONFLICT", `Code sector "${slug}" is not available in this Worker deployment.`);
    }

    const mergedConfig: Record<string, unknown> = {
      ...manifest.defaultConfig,
      ...(existing?.config ?? {}),
      ...(body.config ?? {}),
    };
    assertSectorConfigSafe(slug, mergedConfig);

    const pinned = body.pinned ?? existing?.pinned ?? true;
    const at = now();
    const manifestJson = JSON.stringify(manifest);
    const configJson = JSON.stringify(mergedConfig);
    const fieldsJson = JSON.stringify(manifest.fields);

    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO sektor_modules (slug, id, label, icon, grp, enabled, sort_order, built_in, fields, config, updated_at)
         SELECT ?1, ?2, ?3, ?4, 'custom', 1, (SELECT COALESCE(MAX(sort_order), 0) + 10 FROM sektor_modules), 0, ?5, ?6, ?7
         WHERE true
         ON CONFLICT (slug) DO UPDATE SET
           label = excluded.label,
           icon = excluded.icon,
           enabled = 1,
           fields = excluded.fields,
           config = excluded.config,
           updated_at = excluded.updated_at`,
      ).bind(slug, newId("mod"), manifest.name, manifest.icon, fieldsJson, configJson, at),
      c.env.DB.prepare(
        `INSERT INTO sektor_sector_installs (slug, version, tier, enabled, pinned, archived, manifest, config, installed_at, updated_at)
         VALUES (?1, ?2, ?3, 1, ?4, 0, ?5, ?6, ?7, ?7)
         ON CONFLICT (slug) DO UPDATE SET
           version = excluded.version,
           tier = excluded.tier,
           enabled = 1,
           pinned = excluded.pinned,
           archived = 0,
           manifest = excluded.manifest,
           config = excluded.config,
           updated_at = excluded.updated_at`,
      ).bind(slug, manifest.version, manifest.tier, pinned ? 1 : 0, manifestJson, configJson, at),
      bumpVersion(c.env),
    ]);

    await invalidateBriefCache(c.env);
    const installed = await getInstalledSector(c.env, slug);
    if (!installed) throw new ApiException("INTERNAL", "Failed to load installed sector state.");
    c.set("audit", { action: "sector.install", target: `sector:${slug}`, keys: body });
    return reply(c, "POST /api/sectors/install/:slug", installed, existing && !existing.archived ? 200 : 201);
  });

  app.patch("/api/sectors/install/:slug", async (c) => {
    const slug = c.req.param("slug");
    const body = await readBody(c, sectorPatchInputSchema, 32_768);
    const existing = await getInstalledSector(c.env, slug);
    if (!existing || existing.archived) throw notFound(`Installed sector "${slug}"`);

    const nextEnabled = body.enabled ?? existing.enabled;
    const nextPinned = body.pinned ?? existing.pinned;
    const nextConfig: Record<string, unknown> = body.config !== undefined
      ? { ...existing.config, ...body.config }
      : existing.config;
    assertSectorConfigSafe(slug, nextConfig);

    const at = now();
    const configJson = JSON.stringify(nextConfig);
    await c.env.DB.batch([
      c.env.DB.prepare(
        "UPDATE sektor_sector_installs SET enabled = ?2, pinned = ?3, config = ?4, updated_at = ?5 WHERE slug = ?1",
      ).bind(slug, nextEnabled ? 1 : 0, nextPinned ? 1 : 0, configJson, at),
      c.env.DB.prepare(
        "UPDATE sektor_modules SET enabled = ?2, config = ?3, updated_at = ?4 WHERE slug = ?1",
      ).bind(slug, nextEnabled ? 1 : 0, configJson, at),
      bumpVersion(c.env),
    ]);

    await invalidateBriefCache(c.env);
    const updated = await getInstalledSector(c.env, slug);
    if (!updated) throw notFound(`Installed sector "${slug}"`);
    c.set("audit", { action: "sector.patch", target: `sector:${slug}`, keys: body });
    return reply(c, "PATCH /api/sectors/install/:slug", updated);
  });

  app.delete("/api/sectors/install/:slug", async (c) => {
    const slug = c.req.param("slug");
    const purge = c.req.query("purge") === "1" || c.req.query("purge") === "true";
    const principal = c.get("principal");
    if (purge && principal.kind === "user" && principal.role !== "owner") {
      throw new ApiException("FORBIDDEN", "Only an owner can permanently purge a Sector and its records.");
    }
    const existing = await getInstalledSector(c.env, slug);
    if (!existing) throw notFound(`Installed sector "${slug}"`);

    const at = now();
    if (purge) {
      await c.env.DB.batch([
        c.env.DB.prepare("DELETE FROM sektor_module_records WHERE module_slug = ?1").bind(slug),
        c.env.DB.prepare("DELETE FROM sektor_modules WHERE slug = ?1 AND built_in = 0").bind(slug),
        c.env.DB.prepare("DELETE FROM sektor_sector_installs WHERE slug = ?1").bind(slug),
        bumpVersion(c.env),
      ]);
    } else {
      await c.env.DB.batch([
        c.env.DB.prepare(
          "UPDATE sektor_sector_installs SET archived = 1, enabled = 0, updated_at = ?2 WHERE slug = ?1",
        ).bind(slug, at),
        c.env.DB.prepare(
          "UPDATE sektor_modules SET enabled = 0, updated_at = ?2 WHERE slug = ?1",
        ).bind(slug, at),
        bumpVersion(c.env),
      ]);
    }

    await invalidateBriefCache(c.env);
    c.set("audit", { action: purge ? "sector.purge" : "sector.uninstall", target: `sector:${slug}` });
    return reply(c, "DELETE /api/sectors/install/:slug", { slug, uninstalled: true, purged: purge });
  });
}
