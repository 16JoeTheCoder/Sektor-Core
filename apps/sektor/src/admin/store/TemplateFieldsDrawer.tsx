import { FIELD_TYPES, type FieldDef, type InstalledSectorState, type ProductTemplate } from "@sektor/core";
import { ArrowDown, ArrowUp, LayoutTemplate, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { confirmDialog, toast } from "../lib/dialog";
import { NamedIcon } from "../ui/icons";
import { Badge, Button, cx, Segmented, SlideOver } from "../ui/kit";

const keyOf = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+(.)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : "")).replace(/^[^a-z]+/, "").slice(0, 40) || "field";

/** Pick an industry template, then edit any field. Saved field sets survive reinstalls and registry updates. */
export function TemplateFieldsDrawer({ sector, onClose, onChanged }: { sector: InstalledSectorState; onClose: () => void; onChanged: () => Promise<void> }) {
  const [tab, setTab] = useState<"templates" | "fields">("templates");
  const [templates, setTemplates] = useState<ProductTemplate[]>([]);
  const [fields, setFields] = useState<FieldDef[]>(sector.manifest.fields);
  const [busy, setBusy] = useState<string | null>(null);
  const current = typeof sector.config.template === "string" ? sector.config.template : null;
  useEffect(() => { api("GET /api/sectors/templates").then(setTemplates, (e: unknown) => toast(errorMessage(e), "warn")); }, []);
  useEffect(() => setFields(sector.manifest.fields), [sector.manifest.fields]);

  const apply = async (template: ProductTemplate, strategy: "replace" | "merge") => {
    if (strategy === "replace" && sector.recordCount > 0 && !(await confirmDialog({ title: `Replace the fields with ${template.name}?`, body: "Records keep their data, but fields that are not in the template stop showing until you add them back.", confirmLabel: "Replace fields", tone: "danger" }))) return;
    setBusy(template.id);
    try {
      await api("POST /api/sectors/:slug/apply-template", { params: { slug: sector.slug }, body: { templateId: template.id, strategy, seedSamples: sector.recordCount === 0 } });
      toast(`${template.name} applied.`, "ok");
      await onChanged();
      setTab("fields");
    } catch (e) { toast(errorMessage(e), "warn"); } finally { setBusy(null); }
  };
  const save = async () => {
    setBusy("save");
    try {
      await api("PUT /api/sectors/:slug/schema", { params: { slug: sector.slug }, body: { fields } });
      toast("Fields saved.", "ok");
      await onChanged();
    } catch (e) { toast(errorMessage(e), "warn"); } finally { setBusy(null); }
  };
  const edit = (index: number, patch: Partial<FieldDef>) => setFields((list) => list.map((f, i) => (i === index ? { ...f, ...patch } : f)));
  const move = (index: number, by: number) => setFields((list) => { const next = [...list]; const [f] = next.splice(index, 1); next.splice(index + by, 0, f!); return next; });
  const dirty = JSON.stringify(fields) !== JSON.stringify(sector.manifest.fields);

  return (
    <SlideOver title="Template & Fields" onClose={onClose} width="40rem" testId="template-fields-drawer"
      footer={tab === "fields" ? <><Button onClick={() => setFields(sector.manifest.fields)} disabled={!dirty}>Undo</Button><Button variant="primary" busy={busy === "save"} disabled={!dirty} onClick={() => void save()} testId="save-fields">Save fields</Button></> : undefined}>
      <div className="mb-4"><Segmented label="Template or fields" value={tab} onChange={setTab} options={[{ value: "templates", label: "Industry templates" }, { value: "fields", label: `Fields (${fields.length})` }]} /></div>
      {tab === "templates" ? (
        <ul className="grid gap-2" data-testid="template-list">
          {templates.map((t) => (
            <li key={t.id} className={cx("card flex items-start gap-3 p-3.5", current === t.id && "border-accent")}>
              <NamedIcon name={t.icon} className="mt-0.5 shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-sm font-semibold">{t.name}{current === t.id && <Badge tone="info">Current</Badge>}</p>
                <p className="text-xs text-soft">{t.description}</p>
                <p className="num mt-1 truncate text-2xs text-dim">{t.fields.map((f) => f.key).join(" · ")}</p>
              </div>
              <div className="grid shrink-0 gap-1">
                <Button size="sm" variant="primary" busy={busy === t.id} onClick={() => void apply(t, "replace")} testId={`apply-${t.id}`}>Use</Button>
                <Button size="sm" variant="ghost" busy={busy === t.id} onClick={() => void apply(t, "merge")}>Merge</Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="grid gap-2" data-testid="field-editor">
          {fields.map((f, i) => (
            <div key={i} className="well grid gap-2 p-2.5 sm:grid-cols-[1fr_9rem_auto] sm:items-center">
              <input className="input" aria-label={`Label of field ${i + 1}`} value={f.label} onChange={(e) => edit(i, { label: e.target.value, ...(sector.recordCount === 0 && !sector.manifest.fields.some((x) => x.key === f.key) ? { key: keyOf(e.target.value) } : {}) })} />
              <select className="input" aria-label={`Type of ${f.label}`} value={f.type} onChange={(e) => edit(i, { type: e.target.value as FieldDef["type"] })}>{FIELD_TYPES.filter((t) => t !== "array" && t !== "object").map((t) => <option key={t} value={t}>{t}</option>)}</select>
              <div className="flex items-center gap-0.5">
                <label className="mr-1 flex items-center gap-1 text-2xs text-soft"><input type="checkbox" className="check" checked={f.required === true} onChange={(e) => edit(i, { required: e.target.checked })} />Required</label>
                <button type="button" className="icon-btn" aria-label={`Move ${f.label} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={14} aria-hidden /></button>
                <button type="button" className="icon-btn" aria-label={`Move ${f.label} down`} disabled={i === fields.length - 1} onClick={() => move(i, 1)}><ArrowDown size={14} aria-hidden /></button>
                <button type="button" className="icon-btn" aria-label={`Remove ${f.label}`} disabled={fields.length <= 1} onClick={() => setFields((list) => list.filter((_, j) => j !== i))}><Trash2 size={14} aria-hidden /></button>
              </div>
              <span className="num text-2xs text-dim sm:col-span-3">key: {f.key}</span>
            </div>
          ))}
          <Button icon={Plus} disabled={fields.length >= 48} onClick={() => { let key = "newField"; for (let n = 2; fields.some((f) => f.key === key); n++) key = `newField${n}`; setFields((list) => [...list, { key, label: "New field", type: "text" }]); }} className="justify-self-start">Add field</Button>
          {templates.length === 0 && <p className="flex items-center gap-1.5 text-xs text-dim"><LayoutTemplate size={13} aria-hidden />Loading templates…</p>}
        </div>
      )}
    </SlideOver>
  );
}
