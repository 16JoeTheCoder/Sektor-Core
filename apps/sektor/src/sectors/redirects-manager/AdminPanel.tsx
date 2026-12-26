import type { RedirectRule } from "@sektor/core";
import { ArrowRight, Plus, Signpost, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../../admin/lib/api";
import { timeAgo } from "../../admin/lib/format";
import { AgentButton } from "../../admin/ui/AgentButton";
import { Button, Empty, ErrorState, Panel, Skeleton } from "../../admin/ui/kit";
import type { CodeSectorAdminPanelProps } from "../admin-registry";

export function RedirectsAdminPanel({ readOnly = false, onToast }: CodeSectorAdminPanelProps) {
  const [rules, setRules] = useState<RedirectRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<{ from: string; to: string; status: 301 | 302 }>({ from: "/", to: "/", status: 301 });
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { api("GET /api/sectors/redirects-manager/rules").then((r) => { setRules(r); setError(null); }, (e: unknown) => setError(errorMessage(e))); }, []);
  useEffect(load, [load]);
  const act = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await work(); onToast?.(done); load(); } catch (e) { onToast?.(errorMessage(e), "err"); } finally { setBusy(false); }
  };
  if (error && !rules) return <ErrorState message={error} onRetry={load} />;
  if (!rules) return <Skeleton className="h-48" />;
  return (
    <Panel title="Redirect rules" note={<span className="num text-xs text-dim">served at the edge, cached 5 min</span>} action={<AgentButton source="sectors" label="Redirects" targetRef="@sector:redirects-manager" focus={{ kind: "redirects" }} prompt="Find links that 404 on the site and propose redirects for them." />}>
      {rules.length === 0 ? <Empty icon={Signpost} title="No redirects" body="Add one when a page moves, so old links and search results keep working." /> : (
        <div className="overflow-x-auto"><table className="table" data-testid="redirect-rules">
          <thead><tr><th>From</th><th /><th>To</th><th>Type</th><th className="text-right">Hits</th><th>Last hit</th><th>On</th><th /></tr></thead>
          <tbody>{rules.map((r) => (
            <tr key={r.id}>
              <td className="num">{r.from}</td><td><ArrowRight size={13} className="text-dim" aria-hidden /></td><td className="num max-w-64 truncate">{r.to}</td>
              <td className="num text-xs">{r.status}</td><td className="num text-right">{r.hits}</td><td className="num text-xs text-dim">{r.lastHitAt ? timeAgo(r.lastHitAt) : "never"}</td>
              <td><input type="checkbox" role="switch" className="switch" aria-label={`Turn ${r.from} ${r.enabled ? "off" : "on"}`} disabled={readOnly || busy} checked={r.enabled} onChange={(e) => void act(() => api("PUT /api/sectors/redirects-manager/rules/:id", { params: { id: r.id }, body: { enabled: e.target.checked } }), e.target.checked ? "Redirect on." : "Redirect off.")} /></td>
              <td>{!readOnly && <button type="button" className="icon-btn" aria-label={`Delete redirect from ${r.from}`} onClick={() => void act(() => api("DELETE /api/sectors/redirects-manager/rules/:id", { params: { id: r.id } }), "Redirect deleted.")}><Trash2 size={15} aria-hidden /></button>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      {!readOnly && (
        <form className="mt-4 grid gap-2 border-t border-line pt-4 sm:grid-cols-[1fr_1fr_7rem_auto]" onSubmit={(e) => { e.preventDefault(); void act(() => api("POST /api/sectors/redirects-manager/rules", { body: form }), `${form.from} now redirects.`).then(() => setForm({ from: "/", to: "/", status: 301 })); }}>
          <input className="input num" aria-label="From path" placeholder="/old-path" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} />
          <input className="input num" aria-label="To path or URL" placeholder="/new-path or https://" value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} />
          <select className="input" aria-label="Redirect type" value={form.status} onChange={(e) => setForm({ ...form, status: Number(e.target.value) === 302 ? 302 : 301 })}><option value={301}>301 moved</option><option value={302}>302 temporary</option></select>
          <Button type="submit" icon={Plus} busy={busy} disabled={form.from.length < 2 || !form.to}>Add redirect</Button>
        </form>
      )}
    </Panel>
  );
}
