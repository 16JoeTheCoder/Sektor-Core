/** Tier 1 (Runtime) & Tier 2 (Code) Stackable Sectors engine and registry. */
import type { Hono, MiddlewareHandler } from "hono";
import bundledRegistry from "../../../../registry/sectors.json";
import {
  applyTemplateFields, applyTemplateSchema, canonicalSectorPayload, customSectorCreateSchema, PRODUCT_TEMPLATES, removedFieldKeys, sectorSchemaUpdateSchema, validateFields,
  type CustomSectorCreated, type FieldDef,
  APP_VERSION, isSectorCompatible, sectorInstallInputSchema, sectorPatchInputSchema, sectorRegistryDocumentSchema,
  validateSectorManifest, validateWebhookUrl, verifySectorSha256,
  type InstalledSectorState, type ModuleRecord, type PublicSectorData, type SectorCatalogItem,
  type SectorManifest, type SectorRegistryDocument, type SectorTier,
  compareSemver,
} from "@sektor/core";
import { audited } from "./audit";
import { requireAuth } from "./auth";
import { ensureReady } from "./bootstrap";
import { bumpVersion, newId, now, parse, rows } from "./db";
import { ApiException, notFound, readBody, readJson, reply, validate, type AppEnv } from "./http";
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

/** A remote registry may lag this build: keep the newer manifest per slug and every bundled-only Sector. */
function mergeRegistry(remote: SectorRegistryDocument, bundled: SectorRegistryDocument): SectorRegistryDocument {
  const bySlug = new Map(bundled.sectors.map((s) => [s.slug, s]));
  for (const s of remote.sectors) {
    const local = bySlug.get(s.slug);
    if (!local || compareSemver(s.version, local.version) > 0) bySlug.set(s.slug, s);
  }
  const order = [...bundled.sectors.map((s) => s.slug), ...remote.sectors.map((s) => s.slug).filter((slug) => !bundled.sectors.some((b) => b.slug === slug))];
  return { ...bundled, sectors: order.map((slug) => bySlug.get(slug)!) };
}

/** Loads the Sector registry from SEKTOR_REGISTRY_URL (KV-cached 15m) with instant bundled fallback. */
export async function loadSectorRegistry(env: Env): Promise<{ source: "remote" | "bundled"; doc: SectorRegistryDocument }> {
  const fallback = parsedBundledRegistry();
  const remoteUrl = registryUrlOf(env);

  const cached = await env.KV.get(REGISTRY_CACHE_KEY).catch(() => null);
  if (cached) {
    try {
      const parsed = sectorRegistryDocumentSchema.safeParse(JSON.parse(cached));
      if (parsed.success) return { source: "remote", doc: mergeRegistry(parsed.data, fallback) };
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
    return { source: "remote", doc: mergeRegistry(parsed.data, fallback) };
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
  // Sector state also drives the edge redirect rule cache.
  await env.KV.delete("sektor:redirects:v1").catch(() => {});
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
    // A schema the user customised (template or field editor) survives reinstalls and registry updates.
    if (existing?.config.schemaCustomized === true) manifest.fields = existing.manifest.fields;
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

/* ---------------------------- v2.2: templates, field editor, custom Sectors ---------------------------- */

async function writeSectorSchema(env: Env, state: InstalledSectorState, fields: FieldDef[], config: Record<string, unknown>): Promise<void> {
  const manifest = { ...state.manifest, fields };
  const at = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE sektor_sector_installs SET manifest = ?2, config = ?3, updated_at = ?4 WHERE slug = ?1").bind(state.slug, JSON.stringify(manifest), JSON.stringify(config), at),
    env.DB.prepare("UPDATE sektor_modules SET fields = ?2, config = ?3, updated_at = ?4 WHERE slug = ?1").bind(state.slug, JSON.stringify(fields), JSON.stringify(config), at),
    bumpVersion(env),
  ]);
  await invalidateBriefCache(env);
}

async function editableRuntimeSector(env: Env, slug: string): Promise<InstalledSectorState> {
  const state = await getInstalledSector(env, slug);
  if (!state || state.archived) throw notFound(`Installed sector "${slug}"`);
  if (state.tier !== "runtime") throw new ApiException("BAD_REQUEST", "Code Sectors define their own schema; only runtime Sectors take templates and custom fields.");
  return state;
}

export async function createCustomSector(env: Env, input: unknown, author: string, codeSectorSlugs: ReadonlySet<string>): Promise<CustomSectorCreated> {
    const started = Date.now();
    const body = validate(customSectorCreateSchema, input);
    const [{ doc }, existing, module] = await Promise.all([
      loadSectorRegistry(env),
      getInstalledSector(env, body.slug),
      env.DB.prepare("SELECT slug FROM sektor_modules WHERE slug = ?1").bind(body.slug).first(),
    ]);
    if (doc.sectors.some((entry) => entry.slug === body.slug) || codeSectorSlugs.has(body.slug)) throw new ApiException("CONFLICT", `"${body.slug}" is a registry Sector; install it from the store instead.`);
    if (existing || module) throw new ApiException("CONFLICT", `A Sector or module called "${body.slug}" already exists.`);
    const draft: Omit<SectorManifest, "sha256"> & { sha256: string } = {
      slug: body.slug, name: body.name, tagline: (body.description || `${body.name} records`).slice(0, 140), description: body.description || `Custom Sector created on ${now().slice(0, 10)}.`,
      version: "1.0.0", sektorCompat: `>=${APP_VERSION} <3.0.0`, sha256: "0".repeat(64), tier: "runtime", category: "operations", icon: body.icon,
      author: author.slice(0, 80) || "Site owner", license: "MIT OR Apache-2.0", verified: false, featured: false, viewMode: "table",
      publicApi: body.publicApi, fields: body.fields, defaultConfig: { schemaCustomized: true, custom: true },
      features: ["Created on the fly with no redeploy"], changelog: [{ version: "1.0.0", date: now().slice(0, 10), notes: ["Created in the admin or by an agent."] }],
      previewScreens: [{ id: "admin-table", label: "Admin Table", caption: "Records table generated from the custom fields." }],
      d1Footprint: "Shared sektor_module_records", permissions: ["records:read", "records:write"], tags: ["custom"],
    };
    const validated = validateSectorManifest({ ...draft, sha256: await sha256Text(canonicalSectorPayload(draft)) });
    if (!validated.ok) throw new ApiException("VALIDATION", validated.issues[0]?.message ?? "Invalid Sector definition.", validated.issues);
    const manifest = validated.manifest;
    const seed = (body.seed ?? []).map((data, index) => {
      const issues = validateFields(body.fields, data).filter((issue) => !/not a declared field/.test(issue.message));
      if (issues.some((issue) => !/required|at least/.test(issue.message))) throw new ApiException("VALIDATION", `Seed record ${index + 1}: ${issues[0]?.message}`, issues);
      return data;
    });
    const at = now();
    const config = JSON.stringify(manifest.defaultConfig);
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO sektor_modules (slug, id, label, icon, grp, enabled, sort_order, built_in, fields, config, updated_at)
        VALUES (?1, ?2, ?3, ?4, 'custom', 1, (SELECT COALESCE(MAX(sort_order), 0) + 10 FROM sektor_modules), 0, ?5, ?6, ?7)`).bind(body.slug, newId("mod"), body.name, body.icon, JSON.stringify(body.fields), config, at),
      env.DB.prepare(`INSERT INTO sektor_sector_installs (slug, version, tier, enabled, pinned, archived, manifest, config, installed_at, updated_at)
        VALUES (?1, '1.0.0', 'runtime', 1, 1, 0, ?2, ?3, ?4, ?4)`).bind(body.slug, JSON.stringify(manifest), config, at),
      ...(seed.length ? [env.DB.prepare(`INSERT INTO sektor_module_records (id, module_slug, data, rev, status, updated_at)
        SELECT 'rec_' || lower(hex(randomblob(10))), ?1, value, 1, 'published', ?2 FROM json_each(?3)`).bind(body.slug, at, JSON.stringify(seed))] : []),
      bumpVersion(env),
    ]);
    await invalidateBriefCache(env);
    const state = await getInstalledSector(env, body.slug);
    if (!state) throw new ApiException("INTERNAL", "The new Sector could not be read back.");
    return { slug: body.slug, seeded: seed.length, ms: Date.now() - started, state };
}


export function registerSectorExtensions(app: Hono<AppEnv>, codeSectorSlugs: ReadonlySet<string>): void {
  app.get("/api/sectors/templates", (c) => reply(c, "GET /api/sectors/templates", Object.values(PRODUCT_TEMPLATES)));

  app.post("/api/sectors/custom", async (c) => {
    const created = await createCustomSector(c.env, await readJson(c.req.raw, 512 * 1024), c.get("principal").label, codeSectorSlugs);
    c.set("audit", { action: "sector.custom", target: `sector:${created.slug}`, keys: { seed: created.seeded } });
    return reply(c, "POST /api/sectors/custom", created, 201);
  });

  app.post("/api/sectors/:slug/apply-template", async (c) => {
    const body = await readBody(c, applyTemplateSchema, 4096);
    const state = await editableRuntimeSector(c.env, c.req.param("slug"));
    const fields = applyTemplateFields(state.manifest.fields, body.templateId, body.strategy);
    const config = { ...state.config, template: body.templateId, schemaCustomized: true };
    await writeSectorSchema(c.env, state, fields, config);
    if (body.seedSamples) {
      const samples = PRODUCT_TEMPLATES[body.templateId].sampleRecords;
      await c.env.DB.prepare(`INSERT INTO sektor_module_records (id, module_slug, data, rev, status, updated_at)
        SELECT 'rec_' || lower(hex(randomblob(10))), ?1, value, 1, 'published', ?2 FROM json_each(?3)`).bind(state.slug, now(), JSON.stringify(samples)).run();
    }
    c.set("audit", { action: "sector.template", target: `sector:${state.slug}`, keys: body });
    return reply(c, "POST /api/sectors/:slug/apply-template", (await getInstalledSector(c.env, state.slug))!);
  });

  app.put("/api/sectors/:slug/schema", async (c) => {
    const body = await readBody(c, sectorSchemaUpdateSchema, 128 * 1024);
    const state = await editableRuntimeSector(c.env, c.req.param("slug"));
    const keys = body.fields.map((field) => field.key);
    if (new Set(keys).size !== keys.length) throw new ApiException("VALIDATION", "Field keys must be unique.");
    const config = { ...state.config, schemaCustomized: true };
    await writeSectorSchema(c.env, state, body.fields, config);
    c.set("audit", { action: "sector.schema", target: `sector:${state.slug}`, keys: { fields: keys, removed: removedFieldKeys(state.manifest.fields, body.fields) } });
    return reply(c, "PUT /api/sectors/:slug/schema", (await getInstalledSector(c.env, state.slug))!);
  });
}

async function sha256Text(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  let hex = "";
  for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
