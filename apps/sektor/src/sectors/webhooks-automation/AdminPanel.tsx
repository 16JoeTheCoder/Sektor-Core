import { WEBHOOK_EVENTS, type WebhookDelivery, type WebhookEvent, type WebhookHook } from "@sektor/core";
import { KeyRound, Plus, RotateCw, Send, Trash2, Webhook } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../admin/lib/api";
import { timeAgo } from "../../admin/lib/format";
import { Badge, Button, CopyButton, Empty, ErrorState, Field, Panel, Skeleton } from "../../admin/ui/kit";
import type { CodeSectorAdminPanelProps } from "../admin-registry";

export function WebhooksAdminPanel({ readOnly = false, onToast }: CodeSectorAdminPanelProps) {
  const [hooks, setHooks] = useState<WebhookHook[] | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<{ name: string; url: string; events: WebhookEvent[] }>({ name: "", url: "https://", events: ["page.published"] });
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    Promise.all([api("GET /api/sectors/webhooks-automation/hooks"), api("GET /api/sectors/webhooks-automation/deliveries")])
      .then(([h, d]) => { setHooks(h); setDeliveries(d); setError(null); }, (e: unknown) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);
  const act = async (key: string, work: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try { await work(); if (done) onToast?.(done); load(); } catch (e) { onToast?.(errorMessage(e), "err"); } finally { setBusy(null); }
  };
  if (error && !hooks) return <ErrorState message={error} onRetry={load} />;
  if (!hooks) return <Skeleton className="h-48" />;
  return (
    <div className="grid gap-4" data-testid="webhooks-panel">
      {secret && (
        <div className="card grid gap-2 border-warn p-4" role="status">
          <p className="flex items-center gap-2 text-sm font-semibold"><KeyRound size={15} className="text-warn" aria-hidden />Copy the signing secret now. It is shown once.</p>
          <div className="flex items-center gap-2"><code className="num well min-w-0 flex-1 truncate px-2 py-1.5 text-xs">{secret}</code><CopyButton text={secret} /></div>
          <p className="text-xs text-soft">Check <code className="num">X-Sektor-Signature: sha256=…</code> against an HMAC-SHA256 of the raw body with this secret.</p>
          <Button size="sm" className="justify-self-start" onClick={() => setSecret(null)}>I saved it</Button>
        </div>
      )}
      <Panel title="Webhooks">
        {hooks.length === 0 ? <Empty icon={Webhook} title="No webhooks" body="Send signed events to Zapier, Make, n8n or your own endpoint when pages publish, stock runs low or leads arrive." /> : (
          <ul className="grid gap-2">
            {hooks.map((h) => (
              <li key={h.id} className="well flex flex-wrap items-center gap-3 px-3 py-2.5">
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{h.name}</span><span className="num block truncate text-2xs text-dim">{h.url} · {h.secretPrefix}…</span></span>
                <span className="flex flex-wrap gap-1">{h.events.map((e) => <Badge key={e} tone="plain">{e}</Badge>)}</span>
                <Button size="sm" icon={Send} busy={busy === `test-${h.id}`} disabled={readOnly} onClick={() => void act(`test-${h.id}`, async () => { const d = await api("POST /api/sectors/webhooks-automation/hooks/:id/test", { params: { id: h.id } }); onToast?.(`Test ${d.status}${d.httpStatus ? ` (${d.httpStatus})` : ""}.`, d.status === "delivered" ? "ok" : "err"); })}>Test</Button>
                {!readOnly && <button type="button" className="icon-btn" aria-label={`Delete ${h.name}`} onClick={() => void act(`del-${h.id}`, () => api("DELETE /api/sectors/webhooks-automation/hooks/:id", { params: { id: h.id } }), "Webhook deleted.")}><Trash2 size={15} aria-hidden /></button>}
              </li>
            ))}
          </ul>
        )}
        {!readOnly && (
          <form className="mt-4 grid gap-3 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); void act("create", async () => { const made = await api("POST /api/sectors/webhooks-automation/hooks", { body: form }); setSecret(made.secret); setForm({ name: "", url: "https://", events: ["page.published"] }); }); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name" id="hook-name"><input id="hook-name" className="input" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
              <Field label="Endpoint (HTTPS)" id="hook-url" hint="Private and local addresses are refused."><input id="hook-url" className="input num" required value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} /></Field>
            </div>
            <fieldset className="flex flex-wrap gap-1.5"><legend className="label mb-1.5">Events</legend>
              {WEBHOOK_EVENTS.map((ev) => <button key={ev} type="button" className="chip num" aria-pressed={form.events.includes(ev)} onClick={() => setForm((f) => ({ ...f, events: f.events.includes(ev) ? f.events.filter((x) => x !== ev) : [...f.events, ev] }))}>{ev}</button>)}
            </fieldset>
            <Button type="submit" variant="primary" icon={Plus} busy={busy === "create"} disabled={!form.name || !form.url.startsWith("https://") || form.events.length === 0} className="justify-self-start">Add webhook</Button>
          </form>
        )}
      </Panel>
      <Panel title="Deliveries" note={<span className="num text-xs text-dim">latest {deliveries.length}</span>}>
        {deliveries.length === 0 ? <p className="text-sm text-soft">No deliveries yet. Press Test on a webhook to send one.</p> : (
          <div className="overflow-x-auto"><table className="table" data-testid="webhook-deliveries">
            <thead><tr><th>When</th><th>Event</th><th>Status</th><th className="text-right">HTTP</th><th className="text-right">ms</th><th>Try</th><th /></tr></thead>
            <tbody>{deliveries.map((d) => (
              <tr key={d.id}><td className="num text-xs text-dim">{timeAgo(d.createdAt)}</td><td className="num text-xs">{d.event}</td>
                <td><Badge tone={d.status === "delivered" ? "ok" : d.status === "blocked" ? "warn" : "bad"}>{d.status}</Badge>{d.error && <span className="ml-2 text-2xs text-dim">{d.error.slice(0, 60)}</span>}</td>
                <td className="num text-right">{d.httpStatus ?? "—"}</td><td className="num text-right">{d.durationMs}</td><td className="num">{d.attempt}</td>
                <td>{!readOnly && <Button size="sm" variant="ghost" icon={RotateCw} busy={busy === `replay-${d.id}`} onClick={() => void act(`replay-${d.id}`, () => api("POST /api/sectors/webhooks-automation/deliveries/:id/replay", { params: { id: d.id } }), "Delivery replayed.")}>Replay</Button>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
    </div>
  );
}
