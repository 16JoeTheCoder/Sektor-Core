/** External Sync Hub adapters: pull stock from Accurate Online, Shopify, WooCommerce, Square, Stripe or any REST API. */
import type { ExternalStockConnector, StockProvider } from "@sektor/core";
import { safeFetch } from "../../server/net";

interface AdapterDefaults {
  /** Appended to the connector's endpoint URL. */
  path: string;
  method: "GET" | "POST";
  body?: string;
  /** Dot path to the list inside the response; "" means the response is the list. */
  listPath: string;
  /** Optional dot path to a nested list inside each entry (Shopify variants). */
  itemsPath?: string;
  fieldMap: { sku: string; qty: string; name: string };
  /** How the API key becomes the auth header value. */
  auth: "bearer" | "raw" | "basic";
}

export const ADAPTERS: Record<StockProvider, AdapterDefaults> = {
  "accurate-online": { path: "/api/item/list.do?fields=no,name,quantity&sp.pageSize=100", method: "GET", listPath: "d", fieldMap: { sku: "no", qty: "quantity", name: "name" }, auth: "bearer" },
  shopify: { path: "/admin/api/2025-01/products.json?fields=title,variants&limit=250", method: "GET", listPath: "products", itemsPath: "variants", fieldMap: { sku: "sku", qty: "inventory_quantity", name: "title" }, auth: "raw" },
  woocommerce: { path: "/wp-json/wc/v3/products?per_page=100", method: "GET", listPath: "", fieldMap: { sku: "sku", qty: "stock_quantity", name: "name" }, auth: "basic" },
  square: { path: "/v2/inventory/counts/batch-retrieve", method: "POST", body: "{}", listPath: "counts", fieldMap: { sku: "catalog_object_id", qty: "quantity", name: "catalog_object_id" }, auth: "bearer" },
  stripe: { path: "/v1/products?limit=100&active=true", method: "GET", listPath: "data", fieldMap: { sku: "metadata.sku", qty: "metadata.stock", name: "name" }, auth: "bearer" },
  "generic-rest": { path: "", method: "GET", listPath: "", fieldMap: { sku: "sku", qty: "qty", name: "name" }, auth: "bearer" },
};

const dig = (value: unknown, path: string): unknown => {
  if (!path) return value;
  let node: unknown = value;
  for (const key of path.split(".")) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
};

export interface PulledItem { sku: string; qty: number; name: string }

/** Normalizes a provider response into SKU + quantity pairs using the adapter defaults plus the user's field map. */
export function mapResponse(provider: StockProvider, body: unknown, fieldMap: Record<string, string>): PulledItem[] {
  const adapter = ADAPTERS[provider];
  const map = { ...adapter.fieldMap, ...fieldMap };
  const listPath = fieldMap.listPath ?? adapter.listPath;
  const itemsPath = fieldMap.itemsPath ?? adapter.itemsPath;
  const list = dig(body, listPath);
  if (!Array.isArray(list)) throw new Error(`Expected a list at "${listPath || "(root)"}" in the ${provider} response.`);
  const entries = itemsPath
    ? list.flatMap((parent) => {
      const children = dig(parent, itemsPath);
      const parentName = dig(parent, map.name);
      return Array.isArray(children) ? children.map((child) => ({ child, parentName })) : [];
    })
    : list.map((child) => ({ child, parentName: undefined }));
  const out: PulledItem[] = [];
  for (const { child, parentName } of entries) {
    const sku = dig(child, map.sku);
    const qtyRaw = dig(child, map.qty);
    const qty = typeof qtyRaw === "number" ? qtyRaw : typeof qtyRaw === "string" ? Number(qtyRaw) : Number.NaN;
    if (typeof sku !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(sku) || !Number.isFinite(qty)) continue;
    const name = dig(child, map.name) ?? parentName ?? sku;
    out.push({ sku, qty: Math.max(0, Math.round(qty)), name: typeof name === "string" && name ? name.slice(0, 160) : sku });
  }
  return out.slice(0, 2000);
}

function authValue(adapter: AdapterDefaults, key: string): string {
  if (adapter.auth === "raw") return key;
  if (adapter.auth === "basic") return `Basic ${btoa(key.includes(":") ? key : `${key}:`)}`;
  return `Bearer ${key}`;
}

/** Deterministic fixture used when SEKTOR_MOCK_SYNC=1 (tests and demos never call real APIs). */
export const MOCK_PULL: PulledItem[] = [
  { sku: "KALA-01", qty: 30, name: "Kala Single-Origin 250 g" },
  { sku: "KALA-02", qty: 64, name: "Kala Cold Brew Concentrate" },
  { sku: "KALA-03", qty: 12, name: "Kala Drip Bags x10" },
];

/** One outbound request (one Workers subrequest) through the SSRF guard. */
export async function pullConnector(connector: Pick<ExternalStockConnector, "provider" | "endpointUrl" | "authHeader" | "fieldMap">, apiKey: string, mock: boolean): Promise<PulledItem[]> {
  if (mock) return MOCK_PULL.map((item) => ({ ...item }));
  const adapter = ADAPTERS[connector.provider];
  const url = `${connector.endpointUrl.replace(/\/+$/, "")}${adapter.path}`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (apiKey) headers[connector.authHeader || "Authorization"] = connector.authHeader && connector.authHeader.toLowerCase() !== "authorization" ? apiKey : authValue(adapter, apiKey);
  if (adapter.method === "POST") headers["Content-Type"] = "application/json";
  const response = await safeFetch(url, { method: adapter.method, headers, ...(adapter.body ? { body: adapter.body } : {}) }, 5000);
  if (!response.ok) throw new Error(`${connector.provider} answered ${response.status}.`);
  const text = await response.text();
  if (text.length > 4 * 1024 * 1024) throw new Error("The response is larger than 4 MB.");
  return mapResponse(connector.provider, JSON.parse(text), connector.fieldMap);
}

/** Bidirectional sync pushes the local table back; only the generic REST adapter defines a push contract. */
export async function pushGeneric(endpointUrl: string, authHeader: string, apiKey: string, items: { sku: string; qty: number }[], mock: boolean): Promise<void> {
  if (mock) return;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers[authHeader || "Authorization"] = (authHeader || "Authorization").toLowerCase() === "authorization" ? `Bearer ${apiKey}` : apiKey;
  const response = await safeFetch(endpointUrl, { method: "PUT", headers, body: JSON.stringify({ items }) }, 5000);
  if (!response.ok) throw new Error(`Push answered ${response.status}.`);
}
