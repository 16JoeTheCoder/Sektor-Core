import type { FactRecord, FactSeed, FactValue } from "@sektor/core";
import { keySchema } from "@sektor/core";
import { Plus, RefreshCw, Trash2, Undo2 } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { toast } from "../../lib/dialog";
import { keyify, plural } from "../../lib/format";
import { Link, useUnsavedGuard } from "../../lib/router";
import { useApi } from "../../lib/use-api";
import { Button, cx, ErrorState, Field, IconButton, Modal, Skeleton } from "../../ui/kit";

type FactType = FactSeed["type"];
const TYPES: { value: FactType; label: string }[] = [{ value: "text", label: "Text" }, { value: "number", label: "Number" }, { value: "boolean", label: "Yes or no" }, { value: "url", label: "Link" }];

function ValueInput({ type, value, onChange, label, testId, disabled, id }: { type: FactType; value: FactValue; onChange: (value: FactValue) => void; label?: string; testId?: string; disabled?: boolean; id?: string }) {
  if (type === "boolean") return <input id={id} type="checkbox" role="switch" className="switch" aria-label={label} data-testid={testId} disabled={disabled} checked={value === true} onChange={(event) => onChange(event.target.checked)} />;
  return <input id={id} className={cx("input", type === "number" && "num")} type={type === "number" ? "number" : "text"} step="any" aria-label={label} data-testid={testId} disabled={disabled} maxLength={2000} value={String(value)} onChange={(event) => onChange(type === "number" ? (Number.isNaN(event.target.valueAsNumber) ? 0 : event.target.valueAsNumber) : event.target.value)} />;
}

function AddFact({ taken, onAdd, onClose }: { taken: string[]; onAdd: (fact: FactSeed) => void; onClose: () => void }) {
  const ids = { label: useId(), key: useId(), type: useId(), value: useId() };
  const [label, setLabel] = useState("");
  const [key, setKey] = useState<string | null>(null);
  const [type, setType] = useState<FactType>("text");
  const [value, setValue] = useState<FactValue>("");
  const finalKey = key ?? keyify(label);
  const error = taken.includes(finalKey) ? "Another fact uses this key." : finalKey && !keySchema.safeParse(finalKey).success ? "Start with a letter. Use letters, numbers and underscores." : null;
  return (
    <Modal title="Add a fact" onClose={onClose} width="28rem" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="add-fact" disabled={!label.trim() || !finalKey || error !== null}>Add fact</Button></>}>
      <form id="add-fact" className="grid gap-5" onSubmit={(event) => { event.preventDefault(); onAdd({ key: finalKey, label: label.trim(), type, value }); }}>
        <Field label="Label" id={ids.label}><input id={ids.label} className="input" autoFocus required maxLength={80} placeholder="Support email" value={label} onChange={(event) => setLabel(event.target.value)} /></Field>
        <Field label="Key" id={ids.key} error={error} hint={finalKey ? `{{facts.${finalKey}}}` : undefined}><input id={ids.key} className="input num" required maxLength={64} value={finalKey} onChange={(event) => setKey(event.target.value)} /></Field>
        <Field label="Type" id={ids.type}><select id={ids.type} className="input" value={type} onChange={(event) => { const next = event.target.value as FactType; setType(next); setValue(next === "number" ? 0 : next === "boolean" ? false : ""); }}>{TYPES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
        <Field label="Value" id={ids.value}><ValueInput id={ids.value} type={type} value={value} onChange={setValue} /></Field>
      </form>
    </Modal>
  );
}

export default function Facts() {
  const { canEdit, reloadStatus } = useAdmin();
  const facts = useApi("GET /api/settings/facts");
  const [edits, setEdits] = useState<Record<string, FactSeed>>({});
  const [removed, setRemoved] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<string[] | null>(null);
  const saved = useMemo(() => facts.data ?? [], [facts.data]);
  const rows: (FactRecord & { fresh: boolean })[] = [...saved.map((fact) => ({ ...fact, ...edits[fact.key], fresh: false })), ...Object.values(edits).filter((edit) => !saved.some((fact) => fact.key === edit.key)).map((edit) => ({ ...edit, usedInPages: [], updatedAt: "", fresh: true }))];
  const changed = Object.values(edits).filter((edit) => { const fact = saved.find((item) => item.key === edit.key); return !fact || fact.value !== edit.value || fact.label !== edit.label; });
  const dirty = changed.length > 0 || removed.length > 0;
  useUnsavedGuard(dirty);
  const touched = new Set([...changed.map((edit) => edit.key), ...removed]);
  const pages = [...new Set(saved.filter((fact) => touched.has(fact.key)).flatMap((fact) => fact.usedInPages))];
  const edit = (fact: FactRecord, value: FactValue) => setEdits((current) => ({ ...current, [fact.key]: { key: fact.key, label: fact.label, type: fact.type, value } }));
  const cascade = async () => {
    setBusy(true);
    try {
      const result = await api("PUT /api/settings/facts", { body: { facts: changed.filter((fact) => !removed.includes(fact.key)), ...(removed.length ? { remove: removed } : {}) } });
      facts.set(result.facts);
      setEdits({});
      setRemoved([]);
      setLast(result.affectedPages);
      reloadStatus();
      toast(result.affectedPages.length ? `Facts saved. ${plural(result.affectedPages.length, "page")} updated.` : "Facts saved.");
    } catch (error) { toast(errorMessage(error), "warn"); } finally { setBusy(false); }
  };
  if (!facts.data) return facts.error ? <ErrorState message={facts.error.message} onRetry={() => void facts.reload()} /> : <Skeleton className="h-80" />;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-soft">Change a fact once and every page that uses it changes too.</p>
        <div className="flex flex-wrap gap-2"><Button icon={Plus} disabled={!canEdit} onClick={() => setAdding(true)}>Add fact</Button>
          <Button testId="facts-cascade" variant="primary" icon={RefreshCw} busy={busy} disabled={!canEdit || !dirty} onClick={() => void cascade()}>{pages.length > 0 ? `Save and update ${plural(pages.length, "page")}` : "Save facts"}</Button></div>
      </div>
      {last && last.length > 0 && !dirty && <p className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-ok/35 bg-[#0b1f26] px-4 py-2.5 text-[0.8125rem] text-[#a7f0d3]">Updated {last.map((slug) => <Link key={slug} href={slug.startsWith("blog/") ? `/admin/${slug}` : `/admin/pages/${slug}`} className="chip border-ok/40! text-[#a7f0d3]!">{slug}</Link>)}</p>}
      <ul className="card divide-y divide-line">
        {rows.map((fact) => {
          const gone = removed.includes(fact.key);
          return (
            <li key={fact.key} className={cx("relative grid items-center gap-x-5 gap-y-2.5 p-4 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,15rem)_auto]", touched.has(fact.key) && !gone && "bg-[#10203f]/50")}>
              <div className="min-w-0"><p className={cx("font-medium", gone && "text-dim line-through")}>{fact.label}</p><p className="num truncate text-xs text-dim">{`{{facts.${fact.key}}}`}</p></div>
              <ValueInput type={fact.type} label={fact.label} testId={`fact-${fact.key}`} disabled={!canEdit || gone} value={fact.value} onChange={(value) => edit(fact, value)} />
              <div className="flex flex-wrap gap-1.5">{fact.usedInPages.length === 0 ? <span className="text-xs text-dim">{fact.fresh ? "New" : "Not used yet"}</span> : <><span className="badge badge-info">{plural(fact.usedInPages.length, "page")}</span>{fact.usedInPages.slice(0, 3).map((slug) => <Link key={slug} href={slug.startsWith("blog/") ? `/admin/${slug}` : `/admin/pages/${slug}`} className="badge hover:text-ink">{slug}</Link>)}</>}</div>
              <IconButton label={gone ? `Keep ${fact.label}` : `Remove ${fact.label}`} icon={gone ? Undo2 : Trash2} disabled={!canEdit} className="justify-self-end max-md:absolute max-md:top-3 max-md:right-3" onClick={() => {
                if (fact.fresh) setEdits((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== fact.key)));
                else setRemoved((current) => (gone ? current.filter((key) => key !== fact.key) : [...current, fact.key]));
              }} />
            </li>
          );
        })}
        {rows.length === 0 && <li className="p-8 text-center text-soft">No facts yet.</li>}
      </ul>
      {adding && <AddFact taken={rows.map((fact) => fact.key)} onClose={() => setAdding(false)} onAdd={(fact) => { setEdits((current) => ({ ...current, [fact.key]: fact })); setAdding(false); }} />}
    </>
  );
}
