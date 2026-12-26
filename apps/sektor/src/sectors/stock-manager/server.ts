/**
 * Tier 2 Code Sector: Stock Manager. In-house stock ledger with movement log, CSV import/export and the External Sync
 * Hub. Every route answers 404 while the Sector is not installed and enabled.
 */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Hono, MiddlewareHandler } from "hono";
import {
  defineCodeSectorServer, stockBulkSchema, stockConnectorInputSchema, stockItemInputSchema, stockItemPatchSchema,
  type ExternalStockConnector, type ExternalStockConnectorInfo, type StockSyncResult,
} from "@sektor/core";
import { z } from "zod";
import { bumpVersion, newId, now, parse, rows } from "../../server/db";
import { ApiException, notFound, readBody, reply, type AppEnv } from "../../server/http";
import { assertPublicHttps } from "../../server/net";
import { decryptSecret, encryptSecret, envFlag, secretHint } from "../../server/secrets";
import type { CodeSectorServerHelpers } from "../../server/sectors";
import { pullConnector, pushGeneric } from "./connectors";
import {
  findStock, listMovements, listStock, movementStatement, notifyIfCrossedLow, requireStock, toStockItem, type StockRow,
} from "./store";

const BASE = "/api/sectors/stock-manager";

interface ConnectorRow { id: string; name: string; provider: ExternalStockConnector["provider"]; sync_mode: ExternalStockConnector["syncMode"]; endpoint_url: string; auth_header: string; field_map: string; api_key_enc: string; last_sync_at: string | null; last_sync_status: ExternalStockConnector["lastSyncStatus"]; last_sync_message: string; created_at: string; updated_at: string }
const toConnector = (row: ConnectorRow): ExternalStockConnectorInfo => ({
  id: row.id, name: row.name, provider: row.provider, syncMode: row.sync_mode, endpointUrl: row.endpoint_url, authHeader: row.auth_header,
  fieldMap: parse(row.field_map), hasApiKey: row.api_key_enc !== "", lastSyncAt: row.last_sync_at, lastSyncStatus: row.last_sync_status,
  lastSyncMessage: row.last_sync_message, createdAt: row.created_at, updatedAt: row.updated_at,
});

const CSV_COLUMNS = ["sku", "name", "qty", "reserved", "lowStockThreshold", "unitCost", "location"] as const;
const csvCell = (value: unknown): string => {
  const text = value === undefined || value === null ? "" : String(value);
  // Neutralise spreadsheet formula injection and quote when needed.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((entry) => entry.trim() !== "")) out.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((entry) => entry.trim() !== "")) out.push(row);
  return out;
}

const ownerOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  const principal = c.get("principal");
  if (principal.kind === "user" && principal.role !== "owner") throw new ApiException("FORBIDDEN", "Only an owner can manage sync connectors.");
  await next();
};
const active: MiddlewareHandler<AppEnv> = async (c, next) => {
  await requireStock(c.env);
  await next();
};

export const stockManagerCodeSector = defineCodeSectorServer<Hono<AppEnv>, CodeSectorServerHelpers>({
  slug: "stock-manager",
  tier: "code",
  description: "In-house stock ledger, movement log, CSV import/export and SSRF-safe external sync connectors with low-stock alerts.",
  registerRoutes(app, helpers) {
    const guard = [helpers.requireAuth, helpers.audited, active] as const;

    app.get(`${BASE}/items`, ...guard, async (c) => {
      const items = await listStock(c.env, { q: c.req.query("q"), low: c.req.query("low") === "1" });
      return reply(c, "GET /api/sectors/stock-manager/items", { items, total: items.length });
    });

    app.post(`${BASE}/items`, ...guard, async (c) => {
      const body = await readBody(c, stockItemInputSchema, 16_384);
      if (await findStock(c.env, { sku: body.sku })) throw new ApiException("CONFLICT", `SKU ${body.sku} already exists.`);
      const id = newId("stk");
      const at = now();
      const actor = c.get("principal").label;
      await c.env.DB.batch([
        c.env.DB.prepare(`INSERT INTO sektor_stock_items (id, sku, name, product_record_id, qty, reserved, low_stock_threshold, unit_cost, location, updated_at)
          VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`).bind(id, body.sku, body.name, body.productRecordId ?? null, body.qty, body.reserved, body.lowStockThreshold, body.unitCost ?? null, body.location, at),
        ...(body.qty ? [movementStatement(c.env, { id, sku: body.sku }, body.qty, body.qty, "manual", "Opening balance", actor)] : []),
        bumpVersion(c.env),
      ]);
      const item = toStockItem((await findStock(c.env, { id }))!);
      await notifyIfCrossedLow(c.env, null, item);
      c.set("audit", { action: "stock.create", target: `stock:${body.sku}`, keys: body });
      return reply(c, "POST /api/sectors/stock-manager/items", item, 201);
    });

    app.patch(`${BASE}/items/bulk`, ...guard, async (c) => {
      const body = await readBody(c, stockBulkSchema, 256 * 1024);
      const actor = c.get("principal").label;
      const ids = [...new Set(body.updates.map((update) => update.id))];
      const found = rows<StockRow>(await c.env.DB.prepare(`SELECT * FROM sektor_stock_items WHERE id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(ids)).all());
      const byId = new Map(found.map((row) => [row.id, row]));
      const at = now();
      const statements: D1PreparedStatement[] = [];
      const changed: { before: ReturnType<typeof toStockItem>; after: ReturnType<typeof toStockItem> }[] = [];
      let movements = 0;
      for (const update of body.updates) {
        const row = byId.get(update.id);
        if (!row) throw notFound(`Stock item "${update.id}"`);
        const before = toStockItem(row);
        const qty = update.qty ?? before.qty + (update.delta ?? 0);
        if (qty < 0) throw new ApiException("BAD_REQUEST", `${row.sku} cannot go below zero.`);
        const after = { ...before, qty, reserved: update.reserved ?? before.reserved, lowStockThreshold: update.lowStockThreshold ?? before.lowStockThreshold, updatedAt: at };
        statements.push(c.env.DB.prepare("UPDATE sektor_stock_items SET qty = ?2, reserved = ?3, low_stock_threshold = ?4, updated_at = ?5 WHERE id = ?1").bind(row.id, after.qty, after.reserved, after.lowStockThreshold, at));
        if (qty !== before.qty) {
          statements.push(movementStatement(c.env, row, qty - before.qty, qty, "bulk", body.reason ?? "Bulk save", actor));
          movements++;
        }
        byId.set(row.id, { ...row, qty: after.qty, reserved: after.reserved, low_stock_threshold: after.lowStockThreshold, updated_at: at });
        changed.push({ before, after });
      }
      await c.env.DB.batch([...statements, bumpVersion(c.env)]);
      for (const { before, after } of changed) await notifyIfCrossedLow(c.env, before, after);
      c.set("audit", { action: "stock.bulk", target: "stock", keys: { count: body.updates.length } });
      return reply(c, "PATCH /api/sectors/stock-manager/items/bulk", { items: changed.map(({ after }) => after), movements });
    });

    app.put(`${BASE}/items/:id`, ...guard, async (c) => {
      const body = await readBody(c, stockItemPatchSchema, 16_384);
      const row = await findStock(c.env, { id: c.req.param("id") });
      if (!row) throw notFound("The stock item");
      const before = toStockItem(row);
      if (body.sku && body.sku.toLowerCase() !== row.sku.toLowerCase() && (await findStock(c.env, { sku: body.sku }))) throw new ApiException("CONFLICT", `SKU ${body.sku} already exists.`);
      const next = { ...before, ...body, updatedAt: now() };
      await c.env.DB.batch([
        c.env.DB.prepare(`UPDATE sektor_stock_items SET sku = ?2, name = ?3, product_record_id = ?4, qty = ?5, reserved = ?6, low_stock_threshold = ?7, unit_cost = ?8, location = ?9, updated_at = ?10 WHERE id = ?1`)
          .bind(row.id, next.sku, next.name, next.productRecordId ?? null, next.qty, next.reserved, next.lowStockThreshold, next.unitCost ?? null, next.location, next.updatedAt),
        ...(next.qty !== before.qty ? [movementStatement(c.env, { id: row.id, sku: next.sku }, next.qty - before.qty, next.qty, "manual", "Edited", c.get("principal").label)] : []),
        bumpVersion(c.env),
      ]);
      const item = toStockItem((await findStock(c.env, { id: row.id }))!);
      await notifyIfCrossedLow(c.env, before, item);
      c.set("audit", { action: "stock.update", target: `stock:${item.sku}`, keys: body });
      return reply(c, "PUT /api/sectors/stock-manager/items/:id", item);
    });

    app.delete(`${BASE}/items/:id`, ...guard, async (c) => {
      const row = await findStock(c.env, { id: c.req.param("id") });
      if (!row) throw notFound("The stock item");
      await c.env.DB.batch([c.env.DB.prepare("DELETE FROM sektor_stock_items WHERE id = ?1").bind(row.id), bumpVersion(c.env)]);
      c.set("audit", { action: "stock.delete", target: `stock:${row.sku}` });
      return reply(c, "DELETE /api/sectors/stock-manager/items/:id", { deleted: true });
    });

    app.get(`${BASE}/movements`, ...guard, async (c) => {
      const limit = Number(c.req.query("limit") ?? 100);
      return reply(c, "GET /api/sectors/stock-manager/movements", await listMovements(c.env, { sku: c.req.query("sku") ?? undefined, limit: Number.isFinite(limit) ? limit : 100 }));
    });

    app.get(`${BASE}/export.csv`, ...guard, async (c) => {
      const items = await listStock(c.env, { limit: 5000 });
      const lines = [CSV_COLUMNS.join(","), ...items.map((item) => CSV_COLUMNS.map((key) => csvCell(item[key])).join(","))];
      return c.body(`${lines.join("\n")}\n`, 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="stock.csv"', "Cache-Control": "no-store" });
    });

    app.post(`${BASE}/import`, ...guard, async (c) => {
      const { csv } = await readBody(c, z.strictObject({ csv: z.string().min(1).max(2_000_000) }), 2_100_000);
      const [header = [], ...lines] = parseCsv(csv.replace(/^\uFEFF/, ""));
      const index = Object.fromEntries(header.map((name, i) => [name.trim(), i]));
      if (index.sku === undefined || index.qty === undefined) throw new ApiException("BAD_REQUEST", "The CSV needs at least sku and qty columns.");
      const existing = new Map(rows<StockRow>(await c.env.DB.prepare("SELECT * FROM sektor_stock_items").all()).map((row) => [row.sku.toLowerCase(), row]));
      const actor = c.get("principal").label;
      const at = now();
      const statements: D1PreparedStatement[] = [];
      const errors: string[] = [];
      let created = 0;
      let updated = 0;
      lines.slice(0, 5000).forEach((cells, i) => {
        const get = (key: string) => (index[key] === undefined ? undefined : cells[index[key]!]?.trim().replace(/^'(?=[=+\-@])/, ""));
        const num = (key: string) => (get(key) === undefined || get(key) === "" ? undefined : Number(get(key)));
        const parsed = stockItemInputSchema.safeParse({
          sku: get("sku"), name: get("name") || get("sku"), qty: num("qty"), reserved: num("reserved"), lowStockThreshold: num("lowStockThreshold"),
          unitCost: num("unitCost"), location: get("location") ?? "",
        });
        if (!parsed.success) { errors.push(`Row ${i + 2}: ${parsed.error.issues[0]?.message ?? "invalid"}`); return; }
        const item = parsed.data;
        const row = existing.get(item.sku.toLowerCase());
        if (row) {
          statements.push(c.env.DB.prepare("UPDATE sektor_stock_items SET name = ?2, qty = ?3, reserved = ?4, low_stock_threshold = ?5, unit_cost = ?6, location = ?7, updated_at = ?8 WHERE id = ?1")
            .bind(row.id, item.name, item.qty, item.reserved, item.lowStockThreshold, item.unitCost ?? null, item.location, at));
          if (item.qty !== row.qty) statements.push(movementStatement(c.env, row, item.qty - row.qty, item.qty, "import", "CSV import", actor));
          updated++;
        } else {
          const id = newId("stk");
          statements.push(c.env.DB.prepare(`INSERT INTO sektor_stock_items (id, sku, name, qty, reserved, low_stock_threshold, unit_cost, location, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`)
            .bind(id, item.sku, item.name, item.qty, item.reserved, item.lowStockThreshold, item.unitCost ?? null, item.location, at));
          if (item.qty) statements.push(movementStatement(c.env, { id, sku: item.sku }, item.qty, item.qty, "import", "CSV import", actor));
          existing.set(item.sku.toLowerCase(), { id, sku: item.sku, name: item.name, product_record_id: null, qty: item.qty, reserved: item.reserved, low_stock_threshold: item.lowStockThreshold, unit_cost: item.unitCost ?? null, location: item.location, updated_at: at });
          created++;
        }
      });
      if (statements.length) await c.env.DB.batch([...statements, bumpVersion(c.env)]);
      c.set("audit", { action: "stock.import", target: "stock", keys: { created, updated } });
      return reply(c, "POST /api/sectors/stock-manager/import", { created, updated, errors: errors.slice(0, 50) });
    });

    /* ---------------- External Sync Hub ---------------- */

    app.get(`${BASE}/connectors`, ...guard, async (c) => {
      const result = await c.env.DB.prepare("SELECT * FROM sektor_stock_connectors ORDER BY created_at").all<ConnectorRow>();
      return reply(c, "GET /api/sectors/stock-manager/connectors", rows<ConnectorRow>(result).map(toConnector));
    });

    const checkConnector = (input: { provider: ExternalStockConnector["provider"]; syncMode: ExternalStockConnector["syncMode"]; endpointUrl: string }) => {
      if (input.syncMode !== "in_house" || input.endpointUrl) assertPublicHttps(input.endpointUrl, "Connector URL");
      if (input.syncMode === "bidirectional" && input.provider !== "generic-rest") {
        throw new ApiException("BAD_REQUEST", "Bidirectional sync is available for the Generic REST connector; other providers pull only.");
      }
    };

    app.post(`${BASE}/connectors`, ...guard, ownerOnly, async (c) => {
      const body = await readBody(c, stockConnectorInputSchema, 16_384);
      checkConnector(body);
      const id = newId("con");
      const at = now();
      const enc = body.apiKey ? await encryptSecret(c.env, body.apiKey.trim()) : "";
      await c.env.DB.prepare(`INSERT INTO sektor_stock_connectors (id, name, provider, sync_mode, endpoint_url, auth_header, field_map, api_key_enc, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`).bind(id, body.name, body.provider, body.syncMode, body.endpointUrl, body.authHeader, JSON.stringify(body.fieldMap), enc, at).run();
      c.set("audit", { action: "stock.connector.create", target: `connector:${id}`, keys: { ...body, apiKey: body.apiKey ? secretHint(body.apiKey) : undefined } });
      const row = await c.env.DB.prepare("SELECT * FROM sektor_stock_connectors WHERE id = ?1").bind(id).first<ConnectorRow>();
      return reply(c, "POST /api/sectors/stock-manager/connectors", toConnector(row!), 201);
    });

    app.put(`${BASE}/connectors/:id`, ...guard, ownerOnly, async (c) => {
      const body = await readBody(c, stockConnectorInputSchema.partial(), 16_384);
      const row = await c.env.DB.prepare("SELECT * FROM sektor_stock_connectors WHERE id = ?1").bind(c.req.param("id")).first<ConnectorRow>();
      if (!row) throw notFound("The connector");
      const next = { provider: body.provider ?? row.provider, syncMode: body.syncMode ?? row.sync_mode, endpointUrl: body.endpointUrl ?? row.endpoint_url };
      checkConnector(next);
      const enc = body.apiKey === undefined ? row.api_key_enc : body.apiKey.trim() === "" ? "" : await encryptSecret(c.env, body.apiKey.trim());
      await c.env.DB.prepare(`UPDATE sektor_stock_connectors SET name = ?2, provider = ?3, sync_mode = ?4, endpoint_url = ?5, auth_header = ?6, field_map = ?7, api_key_enc = ?8, updated_at = ?9 WHERE id = ?1`)
        .bind(row.id, body.name ?? row.name, next.provider, next.syncMode, next.endpointUrl, body.authHeader ?? row.auth_header, body.fieldMap ? JSON.stringify(body.fieldMap) : row.field_map, enc, now()).run();
      c.set("audit", { action: "stock.connector.update", target: `connector:${row.id}` });
      const fresh = await c.env.DB.prepare("SELECT * FROM sektor_stock_connectors WHERE id = ?1").bind(row.id).first<ConnectorRow>();
      return reply(c, "PUT /api/sectors/stock-manager/connectors/:id", toConnector(fresh!));
    });

    app.delete(`${BASE}/connectors/:id`, ...guard, ownerOnly, async (c) => {
      const result = await c.env.DB.prepare("DELETE FROM sektor_stock_connectors WHERE id = ?1").bind(c.req.param("id")).run();
      if (!result.meta.changes) throw notFound("The connector");
      c.set("audit", { action: "stock.connector.delete", target: `connector:${c.req.param("id")}` });
      return reply(c, "DELETE /api/sectors/stock-manager/connectors/:id", { deleted: true });
    });

    app.post(`${BASE}/connectors/:id/sync`, ...guard, async (c) => {
      const row = await c.env.DB.prepare("SELECT * FROM sektor_stock_connectors WHERE id = ?1").bind(c.req.param("id")).first<ConnectorRow>();
      if (!row) throw notFound("The connector");
      if (row.sync_mode === "in_house") throw new ApiException("BAD_REQUEST", "This connector is in-house only: there is nothing to pull.");
      const mock = envFlag(c.env, "SEKTOR_MOCK_SYNC");
      const connector = toConnector(row);
      const at = now();
      const actor = c.get("principal").label;
      let outcome: StockSyncResult;
      try {
        if (!mock) assertPublicHttps(row.endpoint_url, "Connector URL");
        const key = row.api_key_enc ? await decryptSecret(c.env, row.api_key_enc) : "";
        const pulled = await pullConnector(connector, key, mock);
        const existing = new Map(rows<StockRow>(await c.env.DB.prepare("SELECT * FROM sektor_stock_items").all()).map((item) => [item.sku.toLowerCase(), item]));
        const statements: D1PreparedStatement[] = [];
        let updated = 0;
        let created = 0;
        let movements = 0;
        const crossed: { before: ReturnType<typeof toStockItem>; after: ReturnType<typeof toStockItem> }[] = [];
        for (const item of pulled) {
          const local = existing.get(item.sku.toLowerCase());
          if (local) {
            if (local.qty === item.qty) continue;
            statements.push(c.env.DB.prepare("UPDATE sektor_stock_items SET qty = ?2, updated_at = ?3 WHERE id = ?1").bind(local.id, item.qty, at));
            statements.push(movementStatement(c.env, local, item.qty - local.qty, item.qty, "sync", `Sync: ${row.name}`, actor));
            const before = toStockItem(local);
            crossed.push({ before, after: { ...before, qty: item.qty } });
            updated++;
            movements++;
          } else {
            const id = newId("stk");
            statements.push(c.env.DB.prepare("INSERT INTO sektor_stock_items (id, sku, name, qty, reserved, low_stock_threshold, location, updated_at) VALUES (?1, ?2, ?3, ?4, 0, 5, '', ?5)").bind(id, item.sku, item.name, item.qty, at));
            if (item.qty) { statements.push(movementStatement(c.env, { id, sku: item.sku }, item.qty, item.qty, "sync", `Sync: ${row.name}`, actor)); movements++; }
            created++;
          }
        }
        if (statements.length) await c.env.DB.batch([...statements, bumpVersion(c.env)]);
        for (const { before, after } of crossed) await notifyIfCrossedLow(c.env, before, after);
        if (row.sync_mode === "bidirectional") {
          const all = rows<StockRow>(await c.env.DB.prepare("SELECT sku, qty FROM sektor_stock_items").all());
          await pushGeneric(row.endpoint_url, row.auth_header, key, all.map(({ sku, qty }) => ({ sku, qty })), mock);
        }
        outcome = { connectorId: row.id, pulled: pulled.length, updated, created, movements, status: "ok", message: `${pulled.length} SKUs pulled${mock ? " (mock)" : ""}.`, at };
      } catch (error) {
        const message = error instanceof ApiException ? error.message : error instanceof Error ? error.message : String(error);
        if (error instanceof ApiException && error.status === 400) throw error;
        outcome = { connectorId: row.id, pulled: 0, updated: 0, created: 0, movements: 0, status: "error", message: message.slice(0, 300), at };
      }
      await c.env.DB.prepare("UPDATE sektor_stock_connectors SET last_sync_at = ?2, last_sync_status = ?3, last_sync_message = ?4 WHERE id = ?1").bind(row.id, at, outcome.status, outcome.message).run();
      c.set("audit", { action: "stock.sync", target: `connector:${row.id}`, keys: { status: outcome.status } });
      return reply(c, "POST /api/sectors/stock-manager/connectors/:id/sync", outcome);
    });
  },
});
