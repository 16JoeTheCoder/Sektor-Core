/** Built-in and custom modules, and the records custom modules hold. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Hono } from "hono";
import { z } from "zod";
import {
  applyDeclaredDefaults, BUILT_IN_MODULES, checkFieldDefs, moduleCreateSchema, moduleUpdateSchema, recordCreateSchema, recordUpdateSchema, validateFields,
  type FieldDef, type ModuleManifest, type ModuleRecord, type Props, type PublishStatus,
} from "@sektor/core";
import { bumpVersion, guard, newId, now, parse, rows } from "./db";
import { ApiException, notFound, readBody, reply, type AppEnv } from "./http";
import { assertRev } from "./pages";
import { emitAfter } from "./events";

interface ModuleRow {
  slug: string; id: string; label: string; icon: string; grp: ModuleManifest["group"]; enabled: number; sort_order: number; built_in: number; fields: string; config: string; records: number;
}
const SELECT = "SELECT m.*, (SELECT COUNT(*) FROM sektor_module_records r WHERE r.module_slug = m.slug) AS records FROM sektor_modules m";
export const MODULES_SQL = `${SELECT} ORDER BY m.sort_order, m.slug`;

export const toModule = (row: ModuleRow): ModuleManifest => ({
  id: row.id, slug: row.slug, label: row.label, icon: row.icon, group: row.grp, enabled: row.enabled === 1, sortOrder: row.sort_order, builtIn: row.built_in === 1,
  fields: parse(row.fields), config: parse(row.config), recordCount: row.built_in === 1 ? 0 : row.records,
});

export async function listModules(env: Env): Promise<ModuleManifest[]> {
  return rows<ModuleRow>(await env.DB.prepare(MODULES_SQL).all()).map(toModule);
}
export async function getModule(env: Env, slug: string): Promise<ModuleManifest> {
  const row = await env.DB.prepare(`${SELECT} WHERE m.slug = ?1`).bind(slug).first<ModuleRow>();
  if (!row) throw notFound(`The module "${slug}"`);
  return toModule(row);
}
export async function getCustomModule(env: Env, slug: string): Promise<ModuleManifest> {
  const module = await getModule(env, slug);
  if (module.builtIn) throw new ApiException("BAD_REQUEST", `${module.label} is built in and has no records.`);
  return module;
}

interface RecordRow { id: string; module_slug: string; data: string; rev: number; status: PublishStatus; updated_at: string }
export const toRecord = (row: RecordRow): ModuleRecord =>
  ({ id: row.id, moduleSlug: row.module_slug, data: parse(row.data), _rev: row.rev, status: row.status, updatedAt: row.updated_at });

export async function findRecord(env: Env, slug: string, id: string): Promise<ModuleRecord | null> {
  const row = await env.DB.prepare("SELECT * FROM sektor_module_records WHERE id = ?1 AND module_slug = ?2").bind(id, slug).first<RecordRow>();
  return row ? toRecord(row) : null;
}

export async function listRecords(env: Env, slug: string, options: { q?: string; limit: number; offset: number }): Promise<{ records: ModuleRecord[]; total: number }> {
  // Matches stored values only, so searching for "name" does not return every record with a name field.
  const where = "module_slug = ?1 AND (?2 = '' OR EXISTS (SELECT 1 FROM json_tree(sektor_module_records.data) WHERE atom IS NOT NULL AND instr(lower(atom), ?2)))";
  const q = (options.q ?? "").trim().toLowerCase().slice(0, 200);
  const [page, count] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM sektor_module_records WHERE ${where} ORDER BY updated_at DESC, id LIMIT ?3 OFFSET ?4`).bind(slug, q, options.limit, options.offset),
    env.DB.prepare(`SELECT COUNT(*) AS total FROM sektor_module_records WHERE ${where}`).bind(slug, q),
  ]);
  return { records: rows<RecordRow>(page).map(toRecord), total: rows<{ total: number }>(count)[0]?.total ?? 0 };
}

export function checkRecord(module: ModuleManifest, data: Props): Props {
  const complete = applyDeclaredDefaults(module.fields, data);
  const issues = validateFields(module.fields, complete);
  if (issues[0]) throw new ApiException("VALIDATION", issues[0].message, issues);
  return complete;
}

export async function writeRecord(
  env: Env, module: ModuleManifest, before: ModuleRecord | null, next: { id?: string; data: Props; status: PublishStatus }, extra: D1PreparedStatement[] = [],
): Promise<ModuleRecord> {
  const record: ModuleRecord = {
    id: before?.id ?? next.id ?? newId("rec"), moduleSlug: module.slug, data: checkRecord(module, next.data), _rev: (before?._rev ?? 0) + 1, status: next.status, updatedAt: now(),
  };
  await env.DB.batch([
    guard(env, "record", record.id, before?._rev ?? null),
    env.DB.prepare("INSERT OR REPLACE INTO sektor_module_records (id, module_slug, data, rev, status, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)")
      .bind(record.id, record.moduleSlug, JSON.stringify(record.data), record._rev, record.status, record.updatedAt),
    ...extra,
    bumpVersion(env),
  ]);
  return record;
}

export const deleteRecordStatements = (env: Env, slug: string, id: string): D1PreparedStatement[] => [
  env.DB.prepare("DELETE FROM sektor_module_records WHERE id = ?1 AND module_slug = ?2").bind(id, slug), bumpVersion(env),
];

function assertFields(fields: FieldDef[]): void {
  const issues = checkFieldDefs(fields);
  if (issues[0]) throw new ApiException("VALIDATION", issues[0].message, issues);
}

export async function setModuleConfig(env: Env, slug: string, config: Record<string, unknown>): Promise<void> {
  if (JSON.stringify(config).length > 32_768) throw new ApiException("TOO_LARGE", "Module settings can be up to 32 KB.");
  await env.DB.batch([
    env.DB.prepare("UPDATE sektor_modules SET config = ?2, updated_at = ?3 WHERE slug = ?1").bind(slug, JSON.stringify(config), now()), bumpVersion(env),
  ]);
}

const reorderSchema = z.strictObject({ slugs: z.array(z.string().max(64)).min(1).max(500) });
const number = (value: string | undefined, fallback: number, max: number) => (value && /^\d{1,9}$/.test(value) ? Math.min(Number(value), max) : fallback);

export function registerModules(app: Hono<AppEnv>): void {
  app.get("/api/modules", async (c) => reply(c, "GET /api/modules", await listModules(c.env)));

  app.post("/api/modules", async (c) => {
    const body = await readBody(c, moduleCreateSchema);
    assertFields(body.fields);
    const at = now();
    const [created] = await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO sektor_modules (slug, id, label, icon, grp, enabled, sort_order, built_in, fields, config, updated_at)
        SELECT ?1, ?2, ?3, ?4, 'custom', 1, (SELECT COALESCE(MAX(sort_order), 0) + 10 FROM sektor_modules), 0, ?5, ?6, ?7 WHERE true ON CONFLICT DO NOTHING`)
        .bind(body.slug, newId("mod"), body.label, body.icon, JSON.stringify(body.fields), JSON.stringify(body.config), at),
      bumpVersion(c.env),
    ]);
    if (!created?.meta.changes) throw new ApiException("CONFLICT", `A module called "${body.slug}" already exists.`);
    c.set("audit", { action: "module.create", target: `module:${body.slug}`, keys: body });
    return reply(c, "POST /api/modules", await getModule(c.env, body.slug), 201);
  });

  app.post("/api/modules/reorder", async (c) => {
    const { slugs } = await readBody(c, reorderSchema);
    const current = (await listModules(c.env)).map((module) => module.slug);
    const unknown = slugs.find((slug) => !current.includes(slug));
    if (unknown) throw notFound(`The module "${unknown}"`);
    const order = [...new Set([...slugs, ...current])].map((slug, i) => ({ slug, sort: i * 10 }));
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE sektor_modules SET sort_order = j.value->>'sort' FROM json_each(?1) AS j WHERE sektor_modules.slug = j.value->>'slug'").bind(JSON.stringify(order)),
      bumpVersion(c.env),
    ]);
    c.set("audit", { action: "module.reorder", target: "modules" });
    return reply(c, "POST /api/modules/reorder", await listModules(c.env));
  });

  app.put("/api/modules/:slug", async (c) => {
    const body = await readBody(c, moduleUpdateSchema);
    const module = await getModule(c.env, c.req.param("slug"));
    if (module.builtIn && body.fields) throw new ApiException("VALIDATION", `${module.label} is built in, so its fields are fixed.`);
    if (body.enabled === false && ["dashboard", "settings"].includes(module.slug)) throw new ApiException("VALIDATION", `${module.label} cannot be turned off.`);
    if (body.fields) assertFields(body.fields);
    if (body.config && JSON.stringify(body.config).length > 32_768) throw new ApiException("TOO_LARGE", "Module settings can be up to 32 KB.");
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE sektor_modules SET label = COALESCE(?2, label), icon = COALESCE(?3, icon), enabled = COALESCE(?4, enabled), sort_order = COALESCE(?5, sort_order),
        fields = COALESCE(?6, fields), config = COALESCE(?7, config), updated_at = ?8 WHERE slug = ?1`).bind(
        module.slug, body.label ?? null, body.icon ?? null, body.enabled === undefined ? null : Number(body.enabled), body.sortOrder ?? null,
        body.fields ? JSON.stringify(body.fields) : null, body.config ? JSON.stringify(body.config) : null, now()),
      bumpVersion(c.env),
    ]);
    c.set("audit", { action: "module.update", target: `module:${module.slug}`, keys: body });
    return reply(c, "PUT /api/modules/:slug", await getModule(c.env, module.slug));
  });

  app.delete("/api/modules/:slug", async (c) => {
    const slug = c.req.param("slug");
    if ((BUILT_IN_MODULES as readonly string[]).includes(slug)) throw new ApiException("FORBIDDEN", "Built-in modules cannot be deleted. Turn this one off instead.");
    const [, removed] = await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM sektor_module_records WHERE module_slug = ?1").bind(slug),
      c.env.DB.prepare("DELETE FROM sektor_modules WHERE slug = ?1 AND built_in = 0").bind(slug),
      bumpVersion(c.env),
    ]);
    if (!removed?.meta.changes) throw notFound(`The module "${slug}"`);
    c.set("audit", { action: "module.delete", target: `module:${slug}` });
    return reply(c, "DELETE /api/modules/:slug", { deleted: true });
  });

  app.get("/api/modules/:slug/records", async (c) => {
    const { slug } = await getCustomModule(c.env, c.req.param("slug"));
    const list = await listRecords(c.env, slug, { q: c.req.query("q"), limit: Math.max(1, number(c.req.query("limit"), 50, 200)), offset: number(c.req.query("offset"), 0, 1e9) });
    return reply(c, "GET /api/modules/:slug/records", list);
  });

  app.post("/api/modules/:slug/records", async (c) => {
    const body = await readBody(c, recordCreateSchema);
    const module = await getCustomModule(c.env, c.req.param("slug"));
    const record = await writeRecord(c.env, module, null, body);
    c.set("audit", { action: "record.create", target: `module:${module.slug}/${record.id}`, keys: body });
    emitAfter(c, "record.written", { sector: module.slug, id: record.id, action: "create" });
    return reply(c, "POST /api/modules/:slug/records", record, 201);
  });

  app.put("/api/modules/:slug/records/:id", async (c) => {
    const { slug, id } = c.req.param();
    const body = await readBody(c, recordUpdateSchema);
    const [module, before] = await Promise.all([getCustomModule(c.env, slug), findRecord(c.env, slug, id)]);
    if (!before) throw notFound("The record");
    assertRev(before._rev, body._rev);
    const record = await writeRecord(c.env, module, before, { data: body.data ?? before.data, status: body.status ?? before.status });
    c.set("audit", { action: "record.save", target: `module:${slug}/${id}`, keys: body });
    emitAfter(c, "record.written", { sector: slug, id, action: "update" });
    return reply(c, "PUT /api/modules/:slug/records/:id", record);
  });

  app.delete("/api/modules/:slug/records/:id", async (c) => {
    const { slug, id } = c.req.param();
    const [removed] = await c.env.DB.batch(deleteRecordStatements(c.env, slug, id));
    if (!removed?.meta.changes) throw notFound("The record");
    c.set("audit", { action: "record.delete", target: `module:${slug}/${id}` });
    return reply(c, "DELETE /api/modules/:slug/records/:id", { deleted: true });
  });
}
