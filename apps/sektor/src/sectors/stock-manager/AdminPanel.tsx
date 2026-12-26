import { STOCK_PROVIDERS, STOCK_SYNC_MODES, type ExternalStockConnectorInfo, type StockItem, type StockMovement, type StockProvider, type StockSyncMode } from "@sektor/core";
import { ArrowDownToLine, ArrowUpFromLine, Boxes, Plug, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errorMessage } from "../../admin/lib/api";
import { timeAgo } from "../../admin/lib/format";
import { AgentButton } from "../../admin/ui/AgentButton";
import { Badge, Button, cx, Empty, ErrorState, Field, Panel, SearchInput, Segmented, Skeleton } from "../../admin/ui/kit";
import type { CodeSectorAdminPanelProps } from "../admin-registry";

const PROVIDER_LABEL: Record<StockProvider, string> = { "accurate-online": "Accurate Online", shopify: "Shopify", woocommerce: "WooCommerce", square: "Square", stripe: "Stripe", "generic-rest": "Generic REST" };
const MODE_LABEL: Record<StockSyncMode, string> = { in_house: "In-house only", external_pull: "Pull from provider", bidirectional: "Two-way (REST only)" };
type Tab = "sheet" | "log" | "sync";

/** A cell that edits a whole number in place and saves on blur or Enter. */
function NumberCell({ value, label, disabled, onSave }: { value: number; label: string; disabled: boolean; onSave: (next: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => { const next = Number(draft); if (Number.isInteger(next) && next >= 0 && next !== value) onSave(next); else setDraft(String(value)); };
  return <input aria-label={label} inputMode="numeric" disabled={disabled} value={draft} onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ""))} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setDraft(String(value)); }}
    className="num w-20 rounded-[var(--adm-r-sm)] border border-transparent bg-transparent px-1.5 py-1 text-right hover:border-line focus:border-accent focus:bg-well focus:outline-none" />;
}

export function StockManagerAdminPanel({ readOnly = false, onToast }: CodeSectorAdminPanelProps) {
  const [tab, setTab] = useState<Tab>("sheet");
  const [items, setItems] = useState<StockItem[] | null>(null);
  const [moves, setMoves] = useState<StockMovement[]>([]);
  const [connectors, setConnectors] = useState<ExternalStockConnectorInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [onlyLow, setOnlyLow] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [delta, setDelta] = useState("10");
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState({ sku: "", name: "", qty: "0", lowStockThreshold: "5", location: "" });
  const [conn, setConn] = useState<{ name: string; provider: StockProvider; syncMode: StockSyncMode; endpointUrl: string; apiKey: string }>({ name: "", provider: "accurate-online", syncMode: "external_pull", endpointUrl: "https://", apiKey: "" });
  const file = useRef<HTMLInputElement>(null);
  const toast = (msg: string, tone: "ok" | "err" = "ok") => onToast?.(msg, tone);

  const load = useCallback(async () => {
    try {
      const [list, log, cons] = await Promise.all([api("GET /api/sectors/stock-manager/items"), api("GET /api/sectors/stock-manager/movements"), api("GET /api/sectors/stock-manager/connectors")]);
      setItems(list.items); setMoves(log); setConnectors(cons); setError(null);
    } catch (e) { setError(errorMessage(e)); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try { await work(); if (done) toast(done); await load(); } catch (e) { toast(errorMessage(e), "err"); } finally { setBusy(null); }
  };
  const shown = useMemo(() => (items ?? []).filter((i) => (!onlyLow || i.qty <= i.lowStockThreshold) && (!query || `${i.sku} ${i.name} ${i.location}`.toLowerCase().includes(query.toLowerCase()))), [items, onlyLow, query]);
  const lowCount = (items ?? []).filter((i) => i.qty <= i.lowStockThreshold).length;
  const setOne = (item: StockItem, patch: { qty?: number; lowStockThreshold?: number }) => run(`cell-${item.id}`, () => api("PATCH /api/sectors/stock-manager/items/bulk", { body: { updates: [{ id: item.id, ...patch }], reason: "Edited in sheet" } }));
  const bulk = (sign: 1 | -1) => {
    const n = Number(delta);
    if (!Number.isInteger(n) || n <= 0 || picked.size === 0) return;
    void run("bulk", () => api("PATCH /api/sectors/stock-manager/items/bulk", { body: { updates: [...picked].map((id) => ({ id, delta: sign * n })), reason: sign > 0 ? "Restock" : "Correction" } }), `${picked.size} SKUs ${sign > 0 ? "restocked" : "reduced"} by ${n}.`);
    setPicked(new Set());
  };
  const exportCsv = () => { window.location.href = "/api/sectors/stock-manager/export.csv"; };
  const importCsv = async (picked: File) => run("import", async () => {
    const result = await api("POST /api/sectors/stock-manager/import", { body: { csv: await picked.text() } });
    toast(`Imported ${result.created} new, ${result.updated} updated${result.errors.length ? `, ${result.errors.length} rows skipped` : ""}.`, result.errors.length ? "err" : "ok");
  });

  if (error && !items) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!items) return <div className="grid gap-3"><Skeleton className="h-10" /><Skeleton className="h-64" /></div>;

  return (
    <div className="grid gap-4" data-testid="stock-manager-panel">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Stock view" value={tab} onChange={setTab} options={[{ value: "sheet", label: "Spreadsheet", testId: "stock-tab-sheet" }, { value: "log", label: "Movement log", testId: "stock-tab-log" }, { value: "sync", label: "External Sync Hub", testId: "stock-tab-sync" }]} />
        <Badge tone={lowCount > 0 ? "bad" : "ok"}>{lowCount > 0 ? `${lowCount} low` : "All stocked"}</Badge>
        <span className="ml-auto" />
        <AgentButton source="stock" label="Restock audit" targetRef="@stock:low" focus={{ kind: "stock" }} prompt="/restock-check" testId="restock-with-agent">Restock Audit with Agent</AgentButton>
      </div>

      {tab === "sheet" && (
        <Panel title="Inventory" note={<span className="num text-xs text-dim">{items.length} SKUs</span>} action={<div className="flex gap-1.5">
          <Button size="sm" icon={ArrowDownToLine} onClick={exportCsv}>Export CSV</Button>
          {!readOnly && <><input ref={file} type="file" accept=".csv,text/csv" className="sr-only" tabIndex={-1} aria-label="Import CSV" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importCsv(f); e.target.value = ""; }} /><Button size="sm" icon={ArrowUpFromLine} busy={busy === "import"} onClick={() => file.current?.click()}>Import CSV</Button></>}
        </div>}>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <SearchInput value={query} onChange={setQuery} label="Search SKUs" className="min-w-48 flex-1" />
            <button type="button" className="chip" aria-pressed={onlyLow} onClick={() => setOnlyLow(!onlyLow)}>Low stock only</button>
            {!readOnly && picked.size > 0 && (
              <span className="flex items-center gap-1.5 rounded-[var(--adm-r)] border border-accent/50 px-2 py-1" data-testid="stock-bulk-bar">
                <span className="num text-xs">{picked.size} selected</span>
                <input aria-label="Amount" className="input num h-7 min-h-0 w-16 py-0 text-xs" value={delta} onChange={(e) => setDelta(e.target.value.replace(/[^0-9]/g, ""))} />
                <Button size="sm" variant="primary" busy={busy === "bulk"} onClick={() => bulk(1)}>Add</Button>
                <Button size="sm" busy={busy === "bulk"} onClick={() => bulk(-1)}>Remove</Button>
              </span>
            )}
          </div>
          {shown.length === 0 ? <Empty icon={Boxes} title={items.length ? "No SKUs match" : "No stock yet"} body={items.length ? "Clear the search or the low-stock filter." : "Add a SKU below, import a CSV, or connect a provider."} /> : (
            <div className="overflow-x-auto">
              <table className="table" data-testid="stock-sheet">
                <thead><tr>{!readOnly && <th className="w-8"><input type="checkbox" className="check" aria-label="Select all" checked={picked.size === shown.length} onChange={(e) => setPicked(e.target.checked ? new Set(shown.map((i) => i.id)) : new Set())} /></th>}<th>SKU</th><th>Name</th><th className="text-right">Qty</th><th className="text-right">Low at</th><th>Location</th><th>Updated</th><th /></tr></thead>
                <tbody>
                  {shown.map((item) => {
                    const low = item.qty <= item.lowStockThreshold;
                    return (
                      <tr key={item.id} data-sku={item.sku}>
                        {!readOnly && <td><input type="checkbox" className="check" aria-label={`Select ${item.sku}`} checked={picked.has(item.id)} onChange={(e) => setPicked((prev) => { const next = new Set(prev); if (e.target.checked) next.add(item.id); else next.delete(item.id); return next; })} /></td>}
                        <td className="num font-medium">{item.sku}</td>
                        <td className="max-w-56 truncate">{item.name}</td>
                        <td className={cx("text-right", low && "text-bad")}><NumberCell value={item.qty} label={`Quantity of ${item.sku}`} disabled={readOnly} onSave={(qty) => void setOne(item, { qty })} /></td>
                        <td className="text-right"><NumberCell value={item.lowStockThreshold} label={`Low-stock threshold of ${item.sku}`} disabled={readOnly} onSave={(lowStockThreshold) => void setOne(item, { lowStockThreshold })} /></td>
                        <td className="text-soft">{item.location || "—"}</td>
                        <td className="num text-xs text-dim">{timeAgo(item.updatedAt)}</td>
                        <td>{low && <Badge tone="bad">Low</Badge>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {!readOnly && (
            <form className="mt-4 grid gap-2 border-t border-line pt-4 sm:grid-cols-[8rem_1fr_6rem_6rem_8rem_auto]" onSubmit={(e) => { e.preventDefault(); void run("add", () => api("POST /api/sectors/stock-manager/items", { body: { sku: form.sku, name: form.name, qty: Number(form.qty) || 0, lowStockThreshold: Number(form.lowStockThreshold) || 0, location: form.location } }), `${form.sku} added.`).then(() => setForm({ sku: "", name: "", qty: "0", lowStockThreshold: "5", location: "" })); }}>
              <input className="input num" aria-label="SKU" placeholder="SKU" required value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
              <input className="input" aria-label="Name" placeholder="Name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <input className="input num" aria-label="Quantity" inputMode="numeric" value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} />
              <input className="input num" aria-label="Low-stock threshold" inputMode="numeric" value={form.lowStockThreshold} onChange={(e) => setForm({ ...form, lowStockThreshold: e.target.value })} />
              <input className="input" aria-label="Location" placeholder="Location" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
              <Button type="submit" icon={Plus} busy={busy === "add"} disabled={!form.sku || !form.name}>Add SKU</Button>
            </form>
          )}
        </Panel>
      )}

      {tab === "log" && (
        <Panel title="Movement log" note={<span className="num text-xs text-dim">latest {moves.length}</span>}>
          {moves.length === 0 ? <Empty icon={RefreshCw} title="No movements yet" body="Every change to a quantity is logged here with who made it." /> : (
            <div className="overflow-x-auto"><table className="table" data-testid="stock-movements">
              <thead><tr><th>When</th><th>SKU</th><th className="text-right">Change</th><th className="text-right">After</th><th>Source</th><th>Reason</th><th>By</th></tr></thead>
              <tbody>{moves.map((m) => (
                <tr key={m.id}><td className="num text-xs text-dim">{timeAgo(m.createdAt)}</td><td className="num">{m.sku}</td>
                  <td className={cx("num text-right font-medium", m.delta > 0 ? "text-ok" : "text-bad")}>{m.delta > 0 ? `+${m.delta}` : m.delta}</td><td className="num text-right">{m.qtyAfter}</td>
                  <td><Badge tone={m.source === "sync" ? "info" : "plain"}>{m.source}</Badge></td><td className="max-w-48 truncate text-soft">{m.reason}</td><td className="text-xs text-dim">{m.actor}</td></tr>
              ))}</tbody>
            </table></div>
          )}
        </Panel>
      )}

      {tab === "sync" && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <Panel title="Connected providers">
            {connectors.length === 0 ? <Empty icon={Plug} title="No providers yet" body="Pull stock from Accurate Online, Shopify, WooCommerce, Square, Stripe or any REST endpoint." /> : (
              <ul className="grid gap-2" data-testid="stock-connectors">
                {connectors.map((c) => (
                  <li key={c.id} className="well flex flex-wrap items-center gap-3 px-3 py-2.5">
                    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{c.name}</span><span className="num text-2xs text-dim">{PROVIDER_LABEL[c.provider]} · {MODE_LABEL[c.syncMode]} · key {c.hasApiKey ? "stored" : "none"}</span></span>
                    <Badge tone={c.lastSyncStatus === "ok" ? "ok" : c.lastSyncStatus === "error" ? "bad" : "plain"}>{c.lastSyncAt ? `${c.lastSyncStatus} ${timeAgo(c.lastSyncAt)}` : "never synced"}</Badge>
                    {c.syncMode !== "in_house" && <Button size="sm" icon={RefreshCw} busy={busy === `sync-${c.id}`} disabled={readOnly} onClick={() => void run(`sync-${c.id}`, async () => { const r = await api("POST /api/sectors/stock-manager/connectors/:id/sync", { params: { id: c.id } }); toast(r.status === "ok" ? `Pulled ${r.pulled}: ${r.updated} updated, ${r.created} new.` : r.message, r.status === "ok" ? "ok" : "err"); })}>Sync now</Button>}
                    {!readOnly && <button type="button" className="icon-btn" aria-label={`Remove ${c.name}`} onClick={() => void run(`del-${c.id}`, () => api("DELETE /api/sectors/stock-manager/connectors/:id", { params: { id: c.id } }), "Provider removed.")}><Trash2 size={15} aria-hidden /></button>}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          {!readOnly && (
            <Panel title="Add a provider">
              <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); void run("conn", () => api("POST /api/sectors/stock-manager/connectors", { body: { name: conn.name, provider: conn.provider, syncMode: conn.syncMode, endpointUrl: conn.endpointUrl, ...(conn.apiKey ? { apiKey: conn.apiKey } : {}) } }), "Provider saved. The key is stored encrypted.").then(() => setConn((c) => ({ ...c, name: "", apiKey: "" }))); }}>
                <Field label="Name" id="conn-name"><input id="conn-name" className="input" required value={conn.name} onChange={(e) => setConn({ ...conn, name: e.target.value })} /></Field>
                <Field label="Provider" id="conn-provider"><select id="conn-provider" className="input" value={conn.provider} onChange={(e) => setConn({ ...conn, provider: e.target.value as StockProvider })}>{STOCK_PROVIDERS.map((p) => <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>)}</select></Field>
                <Field label="Sync mode" id="conn-mode" hint="Two-way works with Generic REST only."><select id="conn-mode" className="input" value={conn.syncMode} onChange={(e) => setConn({ ...conn, syncMode: e.target.value as StockSyncMode })}>{STOCK_SYNC_MODES.map((m) => <option key={m} value={m} disabled={m === "bidirectional" && conn.provider !== "generic-rest"}>{MODE_LABEL[m]}</option>)}</select></Field>
                <Field label="Endpoint (HTTPS)" id="conn-url" hint="Private and local addresses are refused."><input id="conn-url" className="input num" required value={conn.endpointUrl} onChange={(e) => setConn({ ...conn, endpointUrl: e.target.value })} /></Field>
                <Field label="API key" id="conn-key" hint="Encrypted at rest and never shown again."><input id="conn-key" type="password" autoComplete="off" className="input" value={conn.apiKey} onChange={(e) => setConn({ ...conn, apiKey: e.target.value })} /></Field>
                <Button type="submit" variant="primary" icon={Plug} busy={busy === "conn"} disabled={!conn.name || !conn.endpointUrl.startsWith("https://")}>Save provider</Button>
              </form>
            </Panel>
          )}
        </div>
      )}
    </div>
  );
}
