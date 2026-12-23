import type { SentinelConfig } from "@sektor/core";
import { Check, Eraser, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { toast } from "../../lib/dialog";
import { formatNumber, plural, timeAgo } from "../../lib/format";
import { Link } from "../../lib/router";
import { useApi } from "../../lib/use-api";
import { Badge, Button, CopyButton, Empty, ErrorState, Field, Panel, Range, Skeleton } from "../../ui/kit";

export default function Sentinel() {
  const { canEdit, reloadStatus } = useAdmin();
  const ids = { enabled: useId(), pattern: useId(), threshold: useId() };
  const sentinel = useApi("GET /api/agents/sentinel");
  const [config, setConfig] = useState<SentinelConfig | null>(null);
  const [pattern, setPattern] = useState("");
  const [busy, setBusy] = useState<"save" | "purge" | null>(null);
  const data = sentinel.data;
  useEffect(() => { if (data) setConfig((current) => current ?? data.config); }, [data]);
  if (!data || !config) return sentinel.error ? <ErrorState message={sentinel.error.message} onRetry={() => void sentinel.reload()} /> : <Skeleton className="h-80" />;
  const dirty = JSON.stringify(config) !== JSON.stringify(data.config);
  const add = () => { const value = pattern.trim().toLowerCase(); if (value.length >= 2 && !config.customPatterns.includes(value) && config.customPatterns.length < 50) setConfig({ ...config, customPatterns: [...config.customPatterns, value.slice(0, 80)] }); setPattern(""); };
  const save = async () => { setBusy("save"); try { const next = await api("POST /api/agents/sentinel", { body: config }); sentinel.set(next); setConfig(next.config); reloadStatus(); toast("Noise filter saved."); } catch (error) { toast(errorMessage(error), "warn"); } finally { setBusy(null); } };
  const purge = async () => { setBusy("purge"); try { const { purged } = await api("POST /api/agents/sentinel/purge-noise"); toast(purged ? `${plural(purged, "noisy event")} removed.` : "There was no noise to remove."); await sentinel.reload(); reloadStatus(); } catch (error) { toast(errorMessage(error), "warn"); } finally { setBusy(null); } };
  const resolve = async (id: string) => { try { await api("POST /api/agents/sentinel/:id/resolve", { params: { id } }); await sentinel.reload(); reloadStatus(); toast("Marked as fixed."); } catch (error) { toast(errorMessage(error), "warn"); } };
  const open = data.packets.filter((packet) => packet.status === "open");
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <Panel title="Open faults" action={<p className="text-xs text-soft"><span className="num text-sm font-semibold text-ink">{formatNumber(data.droppedTotal)}</span> junk requests dropped</p>}>
        {open.length === 0 ? <Empty icon={ShieldCheck} title="No open faults" body="Real errors show up here. Bot probes never do." /> : <ul className="grid gap-3">{open.map((packet) => (
          <li key={packet.id} className="rounded-lg border border-bad/40 bg-[#1f1222] p-4"><div className="flex items-start gap-3"><TriangleAlert size={17} className="mt-0.5 shrink-0 text-bad" aria-hidden /><div className="min-w-0 flex-1"><h3 className="font-medium">{packet.title}</h3><p className="num mt-0.5 text-xs break-all text-soft">{!packet.title.includes(packet.path) && `${packet.path}, `}{plural(packet.count, "hit")}, {timeAgo(packet.lastSeen).toLowerCase()}</p><p className="mt-2 text-[0.8125rem] whitespace-pre-line text-soft">{packet.brief}</p></div></div>
            <div className="mt-3 flex flex-wrap gap-2 pl-7">{packet.fix.href && <Link href={packet.fix.href} className="btn btn-sm btn-primary">{packet.fix.label}</Link>}<Button size="sm" icon={Check} disabled={!canEdit} onClick={() => void resolve(packet.id)}>Mark as fixed</Button><CopyButton text={packet.brief} label="Copy for an agent" /></div></li>
        ))}</ul>}
      </Panel>
      <Panel title="Noise filter" action={<Button size="sm" icon={Eraser} busy={busy === "purge"} disabled={!canEdit} onClick={() => void purge()}>Purge noise</Button>}>
        <div className="grid gap-6">
          <div className="flex items-center justify-between gap-4"><label htmlFor={ids.enabled} className="label">Drop bot probes and junk requests</label><input id={ids.enabled} type="checkbox" role="switch" className="switch" disabled={!canEdit} checked={config.enabled} onChange={(event) => setConfig({ ...config, enabled: event.target.checked })} /></div>
          <Field label="Faults before an alert" id={ids.threshold} trailing={<span className="num text-xs text-soft">{config.alertThreshold}</span>}><Range id={ids.threshold} label="Faults before an alert" min={1} max={100} value={config.alertThreshold} onChange={(alertThreshold) => setConfig({ ...config, alertThreshold })} /></Field>
          <Field label="Your patterns" id={ids.pattern} hint="Requests whose address contains one of these are dropped.">
            <div className="flex gap-2"><input id={ids.pattern} className="input num" maxLength={80} placeholder="/old-shop/" disabled={!canEdit} value={pattern} onChange={(event) => setPattern(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(); } }} /><Button disabled={!canEdit || pattern.trim().length < 2} onClick={add}>Add</Button></div>
            {config.customPatterns.length > 0 && <div className="mt-1 flex flex-wrap gap-1.5">{config.customPatterns.map((item) => <span key={item} className="chip num pr-1!">{item}<button type="button" aria-label={`Remove ${item}`} disabled={!canEdit} onClick={() => setConfig({ ...config, customPatterns: config.customPatterns.filter((entry) => entry !== item) })} className="grid size-5 place-items-center rounded-full hover:bg-raised"><X size={12} aria-hidden /></button></span>)}</div>}
          </Field>
          <details className="group"><summary className="label flex items-center gap-2">Built-in patterns<Badge><span className="num">{data.builtInPatterns.length}</span></Badge></summary><div className="mt-3 flex max-h-52 flex-wrap gap-1.5 overflow-y-auto">{data.builtInPatterns.map((item) => <span key={item} className="badge num font-normal">{item}</span>)}</div></details>
          <Button variant="primary" className="justify-self-end" busy={busy === "save"} disabled={!canEdit || !dirty} onClick={() => void save()}>Save filter</Button>
        </div>
      </Panel>
    </div>
  );
}
