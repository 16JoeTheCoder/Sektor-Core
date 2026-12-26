/** Stock Manager data layer, shared by its routes, the MCP `stock_adjust` mode and the Operator `stock` tool. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { StockItem, StockMovement } from "@sektor/core";
import { bumpVersion, newId, now, rows } from "../../server/db";
import { emitEvent } from "../../server/events";
import { ApiException, notFound } from "../../server/http";

export interface StockRow { id: string; sku: string; name: string; product_record_id: string | null; qty: number; reserved: number; low_stock_threshold: number; unit_cost: number | null; location: string; updated_at: string }
interface MovementRow { id: string; item_id: string; sku: string; delta: number; qty_after: number; source: StockMovement["source"]; reason: string; actor: string; created_at: string }

export const toStockItem = (row: StockRow): StockItem => ({
  id: row.id, sku: row.sku, name: row.name, ...(row.product_record_id ? { productRecordId: row.product_record_id } : {}), qty: row.qty, reserved: row.reserved,
  lowStockThreshold: row.low_stock_threshold, ...(row.unit_cost === null ? {} : { unitCost: row.unit_cost }), location: row.location, updatedAt: row.updated_at,
});
export const toMovement = (row: MovementRow): StockMovement => ({
  id: row.id, itemId: row.item_id, sku: row.sku, delta: row.delta, qtyAfter: row.qty_after, source: row.source, reason: row.reason, actor: row.actor, createdAt: row.created_at,
});

export const isLow = (item: Pick<StockItem, "qty" | "reserved" | "lowStockThreshold">) => item.qty - item.reserved <= item.lowStockThreshold;

export async function stockActive(env: Env): Promise<boolean> {
  const row = await env.DB.prepare("SELECT enabled, archived FROM sektor_sector_installs WHERE slug = 'stock-manager'").first<{ enabled: number; archived: number }>();
  return row?.enabled === 1 && row.archived === 0;
}
export async function requireStock(env: Env): Promise<void> {
  if (!(await stockActive(env))) throw notFound("The stock-manager sector");
}

export async function listStock(env: Env, options: { q?: string; low?: boolean; limit?: number } = {}): Promise<StockItem[]> {
  const q = (options.q ?? "").trim().toLowerCase();
  const result = await env.DB.prepare(`SELECT * FROM sektor_stock_items WHERE (?1 = '' OR instr(lower(sku || ' ' || name || ' ' || location), ?1))
    ${options.low ? "AND qty - reserved <= low_stock_threshold" : ""} ORDER BY (qty - reserved <= low_stock_threshold) DESC, sku LIMIT ?2`).bind(q, options.limit ?? 500).all<StockRow>();
  return rows<StockRow>(result).map(toStockItem);
}

export async function findStock(env: Env, by: { id?: string; sku?: string }): Promise<StockRow | null> {
  if (by.id) return env.DB.prepare("SELECT * FROM sektor_stock_items WHERE id = ?1").bind(by.id).first<StockRow>();
  if (by.sku) return env.DB.prepare("SELECT * FROM sektor_stock_items WHERE sku = ?1 COLLATE NOCASE").bind(by.sku).first<StockRow>();
  return null;
}

export const movementStatement = (env: Env, item: { id: string; sku: string }, delta: number, qtyAfter: number, source: StockMovement["source"], reason: string, actor: string): D1PreparedStatement =>
  env.DB.prepare("INSERT INTO sektor_stock_movements (id, item_id, sku, delta, qty_after, source, reason, actor, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)")
    .bind(newId("mov"), item.id, item.sku, delta, qtyAfter, source, reason.slice(0, 160), actor.slice(0, 80), now());

/** Fires stock.low once, when an item crosses from healthy to low. */
export async function notifyIfCrossedLow(env: Env, before: Pick<StockItem, "qty" | "reserved" | "lowStockThreshold"> | null, after: StockItem): Promise<void> {
  if (isLow(after) && (!before || !isLow(before))) {
    await emitEvent(env, "stock.low", { sku: after.sku, name: after.name, qty: after.qty, reserved: after.reserved, threshold: after.lowStockThreshold });
  }
}

/** Applies a signed delta (or an absolute quantity) to one SKU and logs the movement in the same batch. */
export async function adjustStock(env: Env, input: { sku?: string; id?: string; delta?: number; qty?: number }, source: StockMovement["source"], reason: string, actor: string): Promise<StockItem> {
  const row = await findStock(env, input);
  if (!row) throw notFound(`Stock item "${input.sku ?? input.id}"`);
  const before = toStockItem(row);
  const target = input.qty ?? before.qty + (input.delta ?? 0);
  if (!Number.isInteger(target) || target < 0) throw new ApiException("BAD_REQUEST", `${row.sku} cannot go below zero (has ${before.qty}).`);
  const delta = target - before.qty;
  const at = now();
  await env.DB.batch([
    env.DB.prepare("UPDATE sektor_stock_items SET qty = ?2, updated_at = ?3 WHERE id = ?1").bind(row.id, target, at),
    movementStatement(env, row, delta, target, source, reason, actor),
    bumpVersion(env),
  ]);
  const after = { ...before, qty: target, updatedAt: at };
  await notifyIfCrossedLow(env, before, after);
  return after;
}

export async function listMovements(env: Env, options: { sku?: string; limit?: number } = {}): Promise<StockMovement[]> {
  const result = await env.DB.prepare("SELECT * FROM sektor_stock_movements WHERE (?1 = '' OR sku = ?1) ORDER BY created_at DESC LIMIT ?2")
    .bind(options.sku ?? "", Math.min(options.limit ?? 100, 500)).all<MovementRow>();
  return rows<MovementRow>(result).map(toMovement);
}

/** Low/zero counts for the urgent alerts endpoint and the L0 brief. */
export async function stockHealth(env: Env): Promise<{ total: number; low: { sku: string; name: string; available: number }[] }> {
  const result = await env.DB.prepare("SELECT sku, name, qty - reserved AS available, (SELECT COUNT(*) FROM sektor_stock_items) AS total FROM sektor_stock_items WHERE qty - reserved <= low_stock_threshold ORDER BY available, sku LIMIT 50")
    .all<{ sku: string; name: string; available: number; total: number }>();
  const list = rows<{ sku: string; name: string; available: number; total: number }>(result);
  const total = list[0]?.total ?? (await env.DB.prepare("SELECT COUNT(*) AS n FROM sektor_stock_items").first<{ n: number }>())?.n ?? 0;
  return { total, low: list.map(({ sku, name, available }) => ({ sku, name, available })) };
}
