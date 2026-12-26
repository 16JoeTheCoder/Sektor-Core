/** Theme and facts. Both keep a snapshot of every change because neither has a revision history. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Hono } from "hono";
import {
  ADMIN_THEMES, adminThemeUpdateSchema, CUSTOM_THEME_PREFIX, resolveAdminThemeSelection, applyPatch, checkFact, checkTheme, DEFAULT_ADMIN_THEME, deepEqual, diffJson, diffTheme, factsUpdateSchema, themeUpdateSchema,
  type AdminThemeSelection, type CustomAdminTheme, type FactRecord, type FactSeed, type FactValue, type FieldChange, type JsonPatchOp, type ThemeState, type ThemeTokens,
} from "@sektor/core";
import { bumpVersion, guard, loadContext, now, parse, rows, type SiteContext } from "./db";
import { ApiException, defer, readBody, readJson, reply, type AppEnv } from "./http";
import { assertRev, rescorePages } from "./pages";
import { snapshotStatement } from "./snapshots";

/* ---------------------------- theme ---------------------------- */

export const themeState = (ctx: SiteContext): ThemeState =>
  ({ tokens: ctx.theme.tokens, _rev: ctx.theme.rev, updatedAt: ctx.theme.updatedAt, contrast: checkTheme(ctx.theme.tokens) });

export function assertReadable(tokens: ThemeTokens): void {
  const contrast = checkTheme(tokens);
  const failing = contrast.filter((pair) => !pair.pass);
  if (failing[0]) {
    const list = failing.map((pair) => `${pair.label} is Lc ${Math.abs(pair.lc)}, needs ${pair.required}`).join("; ");
    throw new ApiException("CONTRAST_BLOCKED", `${list}.`, contrast);
  }
}

export async function writeTheme(env: Env, ctx: SiteContext, tokens: ThemeTokens, extra: D1PreparedStatement[] = []): Promise<SiteContext> {
  assertReadable(tokens);
  const updatedAt = now();
  const rev = ctx.theme.rev + 1;
  await env.DB.batch([
    guard(env, "theme", "site", ctx.theme.rev),
    env.DB.prepare("UPDATE sektor_theme SET tokens = ?1, rev = ?2, updated_at = ?3 WHERE id = 'site'").bind(JSON.stringify(tokens), rev, updatedAt),
    ...extra,
    bumpVersion(env),
  ]);
  return { ...ctx, theme: { tokens, rev, updatedAt } };
}

/* ---------------------------- facts ---------------------------- */

export type FactsDoc = Record<string, { label: string; type: FactSeed["type"]; value: FactValue }>;
export const factsDoc = (ctx: SiteContext): FactsDoc =>
  Object.fromEntries(ctx.facts.map(({ key, label, type, value }) => [key, { label, type, value }]));

export async function factRefs(env: Env): Promise<Map<string, string[]>> {
  const result = await env.DB.prepare("SELECT fact_key, page_slug FROM sektor_facts_refs ORDER BY page_slug").all();
  const refs = new Map<string, string[]>();
  for (const row of rows<{ fact_key: string; page_slug: string }>(result)) refs.set(row.fact_key, [...(refs.get(row.fact_key) ?? []), row.page_slug]);
  return refs;
}

export const toFactRecords = (ctx: SiteContext, refs: Map<string, string[]>): FactRecord[] =>
  ctx.facts.map((fact) => ({ ...fact, usedInPages: refs.get(fact.key) ?? [] }));

function factChanges(before: FactsDoc, after: FactsDoc): FieldChange[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key): FieldChange[] => {
    const [a, b] = [before[key], after[key]];
    if (deepEqual(a, b)) return [];
    const base = { path: `/${key}`, label: (b ?? a)?.label ?? key };
    if (!a) return [{ ...base, kind: "added", after: b?.value }];
    return b ? [{ ...base, kind: "changed", before: a.value, after: b.value }] : [{ ...base, kind: "removed", before: a.value }];
  });
}

/** Moves the fact store from its current state to `next`. Pages resolve facts when served, so they follow at once. */
export async function writeFacts(
  env: Env, ctx: SiteContext, next: FactsDoc, snapshot: { label: string; author: string } | null, extra: D1PreparedStatement[] = [],
): Promise<{ ctx: SiteContext; refs: Map<string, string[]>; affectedPages: string[]; snapshotId: string | null; saved: number }> {
  const before = factsDoc(ctx);
  const refs = await factRefs(env);
  const changes = factChanges(before, next);
  const removed = Object.keys(before).filter((key) => !Object.hasOwn(next, key));
  const inUse = removed.filter((key) => refs.has(key));
  if (inUse[0]) {
    throw new ApiException("CONFLICT", `"${inUse[0]}" is still used on: ${refs.get(inUse[0])?.join(", ")}. Remove it there first.`, Object.fromEntries(inUse.map((key) => [key, refs.get(key)])));
  }
  for (const fact of Object.values(next)) {
    const problem = checkFact(fact);
    if (problem) throw new ApiException("VALIDATION", problem);
  }
  const at = now();
  const touched = Object.entries(next).filter(([key, fact]) => !deepEqual(before[key], fact)).map(([key, fact]) => ({ key, ...fact, value: JSON.stringify(fact.value) }));
  const affectedPages = [...new Set([...touched.map((fact) => fact.key), ...removed].flatMap((key) => refs.get(key) ?? []))].sort();
  if (changes.length === 0 && touched.length === 0) return { ctx, refs, affectedPages, snapshotId: null, saved: 0 };
  let recorded: ReturnType<typeof snapshotStatement> | null = null;
  if (snapshot) {
    const ops: JsonPatchOp[] = diffJson(before, next);
    const { reverseOps } = applyPatch(before, ops, { limits: false });
    recorded = snapshotStatement(env, { target: "facts", ...snapshot, ops, reverseOps, changes, revBefore: ctx.version, revAfter: ctx.version + 1, document: before });
  }
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO sektor_facts (key, label, type, value, updated_at)
      SELECT value->>'key', value->>'label', value->>'type', value->>'value', ?2 FROM json_each(?1) WHERE true
      ON CONFLICT (key) DO UPDATE SET label = excluded.label, type = excluded.type, value = excluded.value, updated_at = excluded.updated_at`).bind(JSON.stringify(touched), at),
    env.DB.prepare("DELETE FROM sektor_facts WHERE key IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(removed)),
    ...(recorded ? [recorded.statement] : []),
    ...extra,
    bumpVersion(env),
  ]);
  const facts = Object.entries(next).map(([key, fact]) => ({ key, ...fact, updatedAt: ctx.facts.find((old) => old.key === key && deepEqual(before[key], fact))?.updatedAt ?? at }));
  const updated: SiteContext = { ...ctx, facts, factMap: Object.fromEntries(facts.map((fact) => [fact.key, fact.value])), version: ctx.version + 1 };
  return { ctx: updated, refs, affectedPages, snapshotId: recorded?.id ?? null, saved: recorded?.saved ?? 0 };
}

export function registerSettings(app: Hono<AppEnv>): void {
  app.get("/api/settings/theme", async (c) => reply(c, "GET /api/settings/theme", themeState(await loadContext(c.env))));

  app.put("/api/settings/theme", async (c) => {
    const body = await readBody(c, themeUpdateSchema, 16_384);
    const ctx = await loadContext(c.env);
    assertRev(ctx.theme.rev, body._rev);
    const before = ctx.theme.tokens;
    if (deepEqual(before, body.tokens)) return reply(c, "PUT /api/settings/theme", themeState(ctx));
    const ops = diffJson(before, body.tokens);
    const { statement } = snapshotStatement(c.env, {
      target: "theme", label: "Theme update", author: c.get("principal").label, ops, reverseOps: applyPatch(before, ops).reverseOps,
      changes: diffTheme(before, body.tokens), revBefore: ctx.theme.rev, revAfter: ctx.theme.rev + 1, document: before,
    });
    const next = await writeTheme(c.env, ctx, body.tokens, [statement]);
    defer(c, rescorePages(c.env, next));
    c.set("audit", { action: "theme.update", target: "theme", keys: Object.fromEntries(ops.map((op) => [op.path.slice(1), true])) });
    return reply(c, "PUT /api/settings/theme", themeState(next));
  });

  app.get("/api/settings/facts", async (c) => {
    const [ctx, refs] = await Promise.all([loadContext(c.env), factRefs(c.env)]);
    return reply(c, "GET /api/settings/facts", toFactRecords(ctx, refs));
  });

  app.put("/api/settings/facts", async (c) => {
    const body = await readBody(c, factsUpdateSchema);
    const ctx = await loadContext(c.env);
    const next = factsDoc(ctx);
    for (const key of body.remove ?? []) delete next[key];
    for (const { key, label, type, value } of body.facts) next[key] = { label, type, value };
    const result = await writeFacts(c.env, ctx, next, { label: "Facts update", author: c.get("principal").label });
    if (result.affectedPages.length) await rescorePages(c.env, result.ctx, result.affectedPages);
    c.set("audit", { action: "facts.update", target: "facts", keys: { facts: body.facts, remove: body.remove } });
    return reply(c, "PUT /api/settings/facts", { facts: toFactRecords(result.ctx, result.refs), affectedPages: result.affectedPages });
  });

  app.get("/api/settings/admin-theme", async (c) => {
    const row = await c.env.DB.prepare("SELECT theme_id, updated_at FROM sektor_admin_prefs WHERE id = 'default'")
      .first<{ theme_id: string; updated_at: string }>();
    let themeId: AdminThemeSelection = resolveAdminThemeSelection(row?.theme_id) ?? DEFAULT_ADMIN_THEME;
    const custom = themeId.startsWith(CUSTOM_THEME_PREFIX) ? await getCustomTheme(c.env, themeId.slice(CUSTOM_THEME_PREFIX.length)) : null;
    if (themeId.startsWith(CUSTOM_THEME_PREFIX) && !custom) themeId = DEFAULT_ADMIN_THEME;
    return reply(c, "GET /api/settings/admin-theme", { themeId, updatedAt: row?.updated_at ?? null, custom });
  });

  app.put("/api/settings/admin-theme", async (c) => {
    const raw = await readJson(c.req.raw, 4096);
    const parsed = adminThemeUpdateSchema.safeParse(raw);
    const themeId = parsed.success ? resolveAdminThemeSelection(parsed.data.themeId) : null;
    if (!themeId) throw new ApiException("BAD_REQUEST", "Unknown admin theme.");
    const custom = themeId.startsWith(CUSTOM_THEME_PREFIX) ? await getCustomTheme(c.env, themeId.slice(CUSTOM_THEME_PREFIX.length)) : null;
    if (themeId.startsWith(CUSTOM_THEME_PREFIX) && !custom) throw new ApiException("BAD_REQUEST", "That custom theme does not exist.");
    if (!themeId.startsWith(CUSTOM_THEME_PREFIX) && !Object.hasOwn(ADMIN_THEMES, themeId)) throw new ApiException("BAD_REQUEST", "Unknown admin theme.");
    const at = now();
    await c.env.DB.prepare(
      "INSERT INTO sektor_admin_prefs (id, theme_id, updated_at) VALUES ('default', ?1, ?2) ON CONFLICT (id) DO UPDATE SET theme_id = excluded.theme_id, updated_at = excluded.updated_at",
    ).bind(themeId, at).run();
    c.set("audit", { action: "admin_theme.update", target: "admin_theme", keys: { themeId } });
    return reply(c, "PUT /api/settings/admin-theme", { themeId, updatedAt: at, custom });
  });
}

interface CustomThemeRow { id: string; name: string; mode: "dark" | "light"; tokens: string; created_at: string; updated_at: string }
export const toCustomTheme = (row: CustomThemeRow): CustomAdminTheme => ({
  id: row.id, name: row.name, mode: row.mode, tokens: parse(row.tokens), createdAt: row.created_at, updatedAt: row.updated_at,
});
export async function getCustomTheme(env: Env, id: string): Promise<CustomAdminTheme | null> {
  const row = await env.DB.prepare("SELECT * FROM sektor_custom_themes WHERE id = ?1").bind(id).first<CustomThemeRow>();
  return row ? toCustomTheme(row) : null;
}
