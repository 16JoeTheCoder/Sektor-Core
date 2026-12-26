/**
 * Static allowlist of content tables and columns, shared by R2 backups, atomic revert and Operator turn checkpoints.
 * Auth tables (sektor_users, sektor_sessions, sektor_api_tokens) are never listed, so they are never restored.
 */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { ApiException } from "./http";
import { rows } from "./db";

export const TABLE_COLUMNS = {
  sektor_schemas: ["id", "manifest", "hash", "updated_at"],
  sektor_pages: ["slug", "title", "status", "rev", "draft_sections", "live_sections", "seo", "live_seo", "live_title", "launch_score", "sort_order", "updated_at"],
  sektor_page_revisions: ["slug", "rev", "title", "kind", "author", "launch_score", "sections", "seo", "created_at"],
  sektor_blog_posts: ["slug", "title", "excerpt", "body", "cover", "tags", "author", "seo", "status", "rev", "seo_score", "reading_minutes", "published_at", "updated_at"],
  sektor_media: ["id", "r2_key", "content_hash", "filename", "mime", "bytes", "width", "height", "focal_x", "focal_y", "alt", "tags", "created_at"],
  sektor_facts: ["key", "label", "type", "value", "updated_at"],
  sektor_facts_refs: ["fact_key", "page_slug"],
  sektor_theme: ["id", "tokens", "rev", "updated_at"],
  sektor_modules: ["slug", "id", "label", "icon", "grp", "enabled", "sort_order", "built_in", "fields", "config", "updated_at"],
  sektor_module_records: ["id", "module_slug", "data", "rev", "status", "updated_at"],
  sektor_sector_installs: ["slug", "version", "tier", "enabled", "pinned", "archived", "manifest", "config", "installed_at", "updated_at"],
  sektor_admin_prefs: ["id", "theme_id", "updated_at"],
  sektor_memory_decisions: ["id", "topic", "decision", "author", "created_at"],
  sektor_i18n_config: ["id", "config", "updated_at"],
  sektor_seo_config: ["id", "config", "updated_at"],
  sektor_custom_themes: ["id", "name", "mode", "tokens", "created_at", "updated_at"],
  sektor_sidebar_prefs: ["id", "prefs", "updated_at"],
  sektor_stock_items: ["id", "sku", "name", "product_record_id", "qty", "reserved", "low_stock_threshold", "unit_cost", "location", "updated_at"],
  sektor_stock_movements: ["id", "item_id", "sku", "delta", "qty_after", "source", "reason", "actor", "created_at"],
  sektor_redirects: ["id", "from_path", "to_url", "status", "enabled", "hits", "last_hit_at", "created_at", "updated_at"],
  sektor_playbooks: ["id", "command", "title", "description", "prompt", "mode", "built_in", "created_at"],
  // v2.4.0. Capabilities and memory tombstones are auth-like and never restored; the knowledge index is rebuilt instead.
  sektor_memory: ["id", "scope_key", "kind", "title", "body", "source", "evidence", "pinned", "status", "superseded_by", "expires_at", "author_id", "author_kind", "rev", "created_at", "updated_at"],
  sektor_np_items: ["id", "seq", "kind", "title", "body", "area", "severity", "status", "rank", "target_version", "votes", "evidence", "proposed_fix", "origin", "untrusted", "duplicate_of", "author_id", "author_kind", "rev", "created_at", "updated_at"],
  sektor_np_votes: ["item_id", "user_id", "created_at"],
  sektor_np_comments: ["id", "item_id", "author_id", "body", "private", "created_at"],
  sektor_np_plans: ["target_version", "body", "rev", "updated_by", "updated_at", "proposal"],
  sektor_np_plan_revisions: ["target_version", "rev", "body", "updated_by", "created_at"],
  sektor_np_briefs: ["id", "target_version", "item_ids", "body", "status", "created_by", "created_at", "exported_at", "committed_path"],
} as const;
export type ContentTable = keyof typeof TABLE_COLUMNS;

/** Backup + revert order: parents before children for INSERT, reversed for DELETE. */
export const BACKUP_TABLES: readonly ContentTable[] = [
  "sektor_schemas", "sektor_pages", "sektor_page_revisions", "sektor_blog_posts", "sektor_media", "sektor_facts", "sektor_facts_refs",
  "sektor_theme", "sektor_modules", "sektor_module_records", "sektor_sector_installs", "sektor_admin_prefs", "sektor_memory_decisions",
  "sektor_i18n_config", "sektor_seo_config", "sektor_custom_themes", "sektor_sidebar_prefs", "sektor_stock_items", "sektor_stock_movements", "sektor_redirects", "sektor_playbooks",
  "sektor_memory", "sektor_np_items", "sektor_np_votes", "sektor_np_comments", "sektor_np_plans", "sektor_np_plan_revisions", "sektor_np_briefs",
];

/** What each Operator checkpoint scope captures. */
export const CHECKPOINT_TABLES: Record<string, readonly ContentTable[]> = {
  pages: ["sektor_pages"],
  facts: ["sektor_facts", "sektor_facts_refs"],
  theme: ["sektor_theme"],
  sectors: ["sektor_modules", "sektor_module_records", "sektor_sector_installs"],
  stock: ["sektor_stock_items", "sektor_stock_movements"],
  blog: ["sektor_blog_posts"],
};

const SQL_IDENT_RE = /^[a-z_][a-z0-9_]*$/;
const isContentTable = (name: string): name is ContentTable => Object.hasOwn(TABLE_COLUMNS, name);

/** Reads whole tables in one batch. */
export async function snapshotTables(env: Env, tables: readonly ContentTable[]): Promise<Record<string, Record<string, unknown>[]>> {
  const results = await env.DB.batch(tables.map((table) => env.DB.prepare(`SELECT * FROM ${table}`)));
  return Object.fromEntries(tables.map((table, index) => [table, rows<Record<string, unknown>>(results[index])]));
}

/**
 * DELETE + INSERT statements that put `tables` back exactly as the snapshot holds them, in `order`. Identifiers come
 * from the static allowlist; values are bound parameters.
 */
export function restoreStatements(
  env: Env,
  snapshot: Record<string, Record<string, unknown>[]>,
  order: readonly ContentTable[],
): { statements: D1PreparedStatement[]; restoredTables: Record<string, number> } {
  const statements: D1PreparedStatement[] = [];
  const restoredTables: Record<string, number> = {};
  const present = order.filter((table) => Object.hasOwn(snapshot, table));
  for (const table of [...present].reverse()) {
    if (!SQL_IDENT_RE.test(table) || !isContentTable(table)) throw new ApiException("VALIDATION", `Invalid table identifier "${table}".`);
    statements.push(env.DB.prepare(`DELETE FROM ${table}`));
  }
  for (const table of present) {
    const tableRows = snapshot[table] ?? [];
    restoredTables[table] = tableRows.length;
    const allowed: readonly string[] = TABLE_COLUMNS[table];
    for (const row of tableRows) {
      const cols = allowed.filter((col) => Object.hasOwn(row, col));
      if (cols.length === 0) continue;
      const values = cols.map((col) => row[col] ?? null);
      statements.push(env.DB.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => `?${i + 1}`).join(", ")})`).bind(...values));
    }
  }
  return { statements, restoredTables };
}

/* ------------------- v2.3.0 lazy, row-scoped Operator checkpoints ------------------- */

/** One copy-on-write capture: the rows of `table` where `col = value` (or the whole table when col is null). */
export interface ScopedEntry { table: ContentTable; col: string | null; value: string | null; rows: Record<string, unknown>[] }
export interface ScopedSnapshot { mode: "scoped"; since: string; entries: ScopedEntry[] }
export interface ScopeTarget { table: ContentTable; col: string | null; value: string | null }

export const scopeKey = (target: ScopeTarget): string => `${target.table}:${target.col ?? "*"}:${target.value ?? "*"}`;
const isScopedSnapshot = (value: unknown): value is ScopedSnapshot => !!value && typeof value === "object" && (value as { mode?: unknown }).mode === "scoped";
export const asScopedSnapshot = (value: unknown): ScopedSnapshot | null => (isScopedSnapshot(value) ? value : null);

function assertColumn(table: ContentTable, col: string): void {
  if (!(TABLE_COLUMNS[table] as readonly string[]).includes(col)) throw new ApiException("VALIDATION", `Invalid column "${table}.${col}".`);
}

/** Reads only the rows a target covers, in one batch. */
export async function readScopes(env: Env, targets: ScopeTarget[]): Promise<ScopedEntry[]> {
  if (targets.length === 0) return [];
  const statements = targets.map((t) => {
    if (!isContentTable(t.table)) throw new ApiException("VALIDATION", `Invalid table identifier "${t.table}".`);
    if (t.col === null) return env.DB.prepare(`SELECT * FROM ${t.table}`);
    assertColumn(t.table, t.col);
    return env.DB.prepare(`SELECT * FROM ${t.table} WHERE ${t.col} = ?1`).bind(t.value);
  });
  const results = await env.DB.batch(statements);
  return targets.map((t, i) => ({ ...t, rows: rows<Record<string, unknown>>(results[i]) }));
}

/** DELETE + INSERT that put each captured slice back; rows outside the slices are never touched. */
export function restoreScopedStatements(env: Env, snapshot: ScopedSnapshot): { statements: D1PreparedStatement[]; restoredTables: Record<string, number> } {
  const statements: D1PreparedStatement[] = [];
  const restoredTables: Record<string, number> = {};
  // Newest capture first, oldest last: a row captured before a later whole-table capture keeps its original state.
  for (const entry of [...snapshot.entries].reverse()) {
    if (!isContentTable(entry.table)) throw new ApiException("VALIDATION", `Invalid table identifier "${entry.table}".`);
    if (entry.col === null) statements.push(env.DB.prepare(`DELETE FROM ${entry.table}`));
    else { assertColumn(entry.table, entry.col); statements.push(env.DB.prepare(`DELETE FROM ${entry.table} WHERE ${entry.col} = ?1`).bind(entry.value)); }
    const allowed: readonly string[] = TABLE_COLUMNS[entry.table];
    for (const row of entry.rows) {
      const cols = allowed.filter((col) => Object.hasOwn(row, col));
      if (cols.length === 0) continue;
      statements.push(env.DB.prepare(`INSERT INTO ${entry.table} (${cols.join(", ")}) VALUES (${cols.map((_, i) => `?${i + 1}`).join(", ")})`).bind(...cols.map((col) => row[col] ?? null)));
    }
    restoredTables[entry.table] = (restoredTables[entry.table] ?? 0) + entry.rows.length;
  }
  // Stock movements are an append-only log: drop the ones written after the turn began for the restored SKUs.
  for (const entry of snapshot.entries) {
    if (entry.table === "sektor_stock_items" && entry.col === "sku") statements.push(env.DB.prepare("DELETE FROM sektor_stock_movements WHERE sku = ?1 AND created_at >= ?2").bind(entry.value, snapshot.since));
  }
  return { statements, restoredTables };
}
