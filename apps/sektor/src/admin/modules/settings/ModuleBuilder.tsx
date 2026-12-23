import { fieldDefSchema, hydrateDefaults, type FieldDef, type FieldType, type ModuleManifest, type Props } from "@sektor/core";
import { Plus, Trash2 } from "lucide-react";
import { useCallback, useId, useMemo, useState, type FormEvent } from "react";
import { FieldForm } from "../../fields/FieldForm";
import type { FormState } from "../../fields/context";
import { SortableList } from "../../fields/SortableList";
import { api, errorMessage } from "../../lib/api";
import { keyify, slugify } from "../../lib/format";
import { useApi } from "../../lib/use-api";
import { NamedIcon, PICKABLE_ICONS } from "../../ui/icons";
import { Button, cx, Field, IconButton, Modal } from "../../ui/kit";

const TYPE_LABELS: Record<FieldType, string> = {
  text: "Short text", textarea: "Long text", markdown: "Formatted text", number: "Number", boolean: "Yes or no", color: "Color", media: "Image", select: "Choice", url: "Link", array: "List", object: "Group", fact_ref: "Fact",
};
const ALL_TYPES = Object.keys(TYPE_LABELS) as FieldType[];
const SIMPLE_TYPES = ALL_TYPES.filter((type) => type !== "array" && type !== "object");

interface FieldDraft { id: string; def: FieldDef; autoKey: boolean; options: string; itemType: FieldType; children: FieldDraft[] }
let counter = 0;
const uid = () => `field-${++counter}`;
const blank = (label = "", type: FieldType = "text", required = false): FieldDraft => ({ id: uid(), def: { key: keyify(label), label, type, required }, autoKey: true, options: "", itemType: "text", children: [] });
const fromDef = (def: FieldDef): FieldDraft => ({
  id: uid(), def, autoKey: false, options: (def.options ?? def.item?.options ?? []).map((option) => option.label).join("\n"), itemType: def.item?.type ?? "text", children: (def.type === "object" ? def.fields : def.item?.fields)?.map(fromDef) ?? [],
});
function toDef(draft: FieldDraft): FieldDef {
  const { options: previous, fields: _fields, item, required, ...base } = draft.def;
  const known = previous ?? item?.options ?? [];
  const options = [...new Set(draft.options.split("\n").map((line) => line.trim()).filter(Boolean))].map((label) => known.find((option) => option.label === label) ?? { value: slugify(label) || label, label });
  const children = draft.children.map(toDef);
  return {
    ...base, label: base.label.trim(), ...(required ? { required: true } : {}),
    ...(base.type === "select" ? { options } : {}), ...(base.type === "object" ? { fields: children } : {}),
    ...(base.type === "array" ? { item: { key: item?.key ?? "item", label: item?.label ?? "Item", type: draft.itemType, ...(draft.itemType === "object" ? { fields: children } : {}), ...(draft.itemType === "select" ? { options } : {}) } } : {}),
  };
}
function problem(drafts: FieldDraft[]): string | null {
  const keys = new Set<string>();
  for (const draft of drafts) {
    if (!draft.def.label.trim()) return "Every field needs a label.";
    if (keys.has(draft.def.key)) return `Two fields use the key "${draft.def.key}".`;
    keys.add(draft.def.key);
    const choice = draft.def.type === "select" || (draft.def.type === "array" && draft.itemType === "select");
    if (choice && !draft.options.trim()) return `Add at least one option to ${draft.def.label}.`;
    if (draft.def.type === "object" || (draft.def.type === "array" && draft.itemType === "object")) {
      if (draft.children.length === 0) return `Add at least one field to ${draft.def.label}.`;
      const nested = problem(draft.children);
      if (nested) return nested;
    }
    if (!fieldDefSchema.safeParse(toDef(draft)).success) return `${draft.def.label}: check its key. Use letters, numbers and underscores.`;
  }
  return null;
}

function FieldRows({ drafts, onChange, depth }: { drafts: FieldDraft[]; onChange: (drafts: FieldDraft[]) => void; depth: number }) {
  const base = useId();
  const patch = (id: string, change: (draft: FieldDraft) => FieldDraft) => onChange(drafts.map((draft) => (draft.id === id ? change(draft) : draft)));
  const types = depth < 2 ? ALL_TYPES : SIMPLE_TYPES;
  return (
    <div className="grid gap-2">
      <SortableList ids={drafts.map((draft) => draft.id)} labels={drafts.map((draft) => draft.def.label || "field")} className="grid gap-2" onReorder={(order) => onChange(order.flatMap((index) => drafts[index] ?? []))}>
        {(index, handle) => {
          const draft = drafts[index];
          if (!draft) return null;
          const setDef = (change: Partial<FieldDef>) => patch(draft.id, (current) => ({ ...current, def: { ...current.def, ...change } }));
          const listOf = draft.def.type === "array";
          const nested = draft.def.type === "object" || (listOf && draft.itemType === "object");
          const choice = draft.def.type === "select" || (listOf && draft.itemType === "select");
          const id = `${base}-${draft.id}`;
          return (
            <div className={cx("rounded-lg border border-line p-3", depth === 0 ? "bg-side" : "bg-card")}>
              <div className="flex items-center gap-1">
                {handle.grip}
                <input className="input" data-testid={depth === 0 ? `builder-field-label-${index}` : undefined} aria-label="Field label" placeholder="Field label" maxLength={80} value={draft.def.label}
                  onChange={(event) => { const label = event.target.value; patch(draft.id, (current) => ({ ...current, def: { ...current.def, label, key: current.autoKey ? keyify(label) : current.def.key } })); }} />
                <span className="hidden sm:flex">{handle.buttons}</span><IconButton label={`Remove ${draft.def.label || "field"}`} icon={Trash2} disabled={depth === 0 && drafts.length === 1} onClick={() => onChange(drafts.filter((item) => item.id !== draft.id))} />
              </div>
              <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-2.5 pl-6">
                <select className="input w-40!" aria-label={`Type of ${draft.def.label || "field"}`} data-testid={depth === 0 ? `builder-field-type-${index}` : undefined} value={draft.def.type} onChange={(event) => { const { default: _default, min: _min, max: _max, ...rest } = draft.def; patch(draft.id, (current) => ({ ...current, def: { ...rest, type: event.target.value as FieldType } })); }}>{types.map((type) => <option key={type} value={type}>{TYPE_LABELS[type]}</option>)}</select>
                {listOf && <select className="input w-40!" aria-label="What the list holds" value={draft.itemType} onChange={(event) => patch(draft.id, (current) => ({ ...current, itemType: event.target.value as FieldType }))}>{[...SIMPLE_TYPES, ...(depth < 2 ? (["object"] as const) : [])].map((type) => <option key={type} value={type}>of {TYPE_LABELS[type].toLowerCase()}</option>)}</select>}
                <input className="input num w-36! text-xs!" aria-label={`Key of ${draft.def.label || "field"}`} placeholder="key" maxLength={64} value={draft.def.key} onChange={(event) => patch(draft.id, (current) => ({ ...current, autoKey: false, def: { ...current.def, key: event.target.value } }))} />
                <span className="flex items-center gap-2 text-[0.8125rem] text-soft"><input id={`${id}-required`} type="checkbox" className="check" checked={draft.def.required === true} onChange={(event) => setDef({ required: event.target.checked })} /><label htmlFor={`${id}-required`}>Required</label></span>
              </div>
              {choice && <div className="mt-3 pl-6"><Field label="Options, one per line" id={`${id}-options`}><textarea id={`${id}-options`} className="input" rows={3} value={draft.options} onChange={(event) => patch(draft.id, (current) => ({ ...current, options: event.target.value }))} /></Field></div>}
              {nested && <div className="mt-3 pl-3 sm:pl-6"><FieldRows depth={depth + 1} drafts={draft.children} onChange={(children) => patch(draft.id, (current) => ({ ...current, children }))} /></div>}
            </div>
          );
        }}
      </SortableList>
      <Button size="sm" icon={Plus} className="justify-self-start" onClick={() => onChange([...drafts, blank()])}>Add field</Button>
    </div>
  );
}

export function ModuleBuilder({ module, taken, onClose, onSaved }: { module: ModuleManifest | null; taken: string[]; onClose: () => void; onSaved: (module: ModuleManifest, created: boolean) => Promise<void> }) {
  const ids = { label: useId(), slug: useId() };
  const facts = useApi("GET /api/settings/facts");
  const theme = useApi("GET /api/settings/theme");
  const [label, setLabel] = useState(module?.label ?? "");
  const [slug, setSlug] = useState<string | null>(module?.slug ?? null);
  const [icon, setIcon] = useState(module?.icon ?? "Box");
  const [drafts, setDrafts] = useState<FieldDraft[]>(() => module?.fields.map(fromDef) ?? [blank("Title", "text", true)]);
  const [sample, setSample] = useState<Props>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finalSlug = slug ?? slugify(label);
  const slugTaken = !module && taken.includes(finalSlug);
  const issue = useMemo(() => problem(drafts), [drafts]);
  const fields = useMemo(() => drafts.filter((draft) => draft.def.label.trim() && draft.def.key).map(toDef), [drafts]);
  const sampleProps = useMemo(() => hydrateDefaults(fields, sample), [fields, sample]);
  const updateSample = useCallback((change: (state: FormState) => FormState) => setSample((current) => change({ props: hydrateDefaults(fields, current), bindings: {} }).props), [fields]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (issue) return setError(issue);
    setBusy(true);
    setError(null);
    try {
      const saved = module ? await api("PUT /api/modules/:slug", { params: { slug: module.slug }, body: { label: label.trim(), icon, fields } }) : await api("POST /api/modules", { body: { slug: finalSlug, label: label.trim(), icon, fields } });
      await onSaved(saved, !module);
    } catch (cause) { setError(errorMessage(cause)); setBusy(false); }
  };

  return (
    <Modal title={module ? `Edit ${module.label}` : "Register a custom module"} onClose={onClose} width="68rem" testId="module-builder" footer={
      <>{(error ?? (label ? issue : null)) && <p role="alert" className="mr-auto self-center text-[0.8125rem] text-[#fbc565]">{error ?? issue}</p>}<Button onClick={onClose}>Cancel</Button><Button type="submit" form="module-form" testId="module-save" variant="primary" busy={busy} disabled={!label.trim() || !finalSlug || slugTaken || issue !== null}>{module ? "Save module" : "Create module"}</Button></>
    }>
      <div className="grid gap-x-8 gap-y-8 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <form id="module-form" className="grid min-w-0 content-start gap-5" onSubmit={(event) => void submit(event)}>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Name" id={ids.label}><input id={ids.label} name="label" className="input" autoFocus required maxLength={60} placeholder="Catalogue" value={label} onChange={(event) => setLabel(event.target.value)} /></Field>
            <Field label="Address" id={ids.slug} error={slugTaken ? "Another module uses this address." : null}><input id={ids.slug} name="slug" className="input num" required maxLength={64} disabled={module !== null} value={finalSlug} onChange={(event) => setSlug(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))} onBlur={() => { if (slug !== null && !module) setSlug(slugify(slug)); }} /></Field>
          </div>
          <div className="grid gap-1.5"><p className="label" id={`${ids.label}-icon`}>Icon</p>
            <div role="radiogroup" aria-labelledby={`${ids.label}-icon`} className="well grid max-h-30 grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-1 overflow-y-auto p-1.5">{PICKABLE_ICONS.map((name) => <button key={name} type="button" role="radio" aria-checked={icon === name} aria-label={name.replace(/([a-z])([A-Z0-9])/g, "$1 $2")} title={name} onClick={() => setIcon(name)} className={cx("grid h-9 place-items-center rounded-md transition-colors", icon === name ? "bg-[#1a2b50] text-sky shadow-[inset_0_0_0_1px_#3b82f6]" : "text-dim hover:bg-raised hover:text-ink")}><NamedIcon name={name} /></button>)}</div>
          </div>
          <div className="grid gap-2"><p className="label">Fields</p><FieldRows drafts={drafts} onChange={setDrafts} depth={0} /></div>
        </form>
        <section aria-label="Form preview" className="min-w-0"><div className="rounded-xl border border-line bg-side lg:sticky lg:top-0"><p className="flex items-center gap-2.5 border-b border-line px-4 py-3 font-medium"><NamedIcon name={icon} className="text-sky" />{label || "Untitled module"}</p><div className="p-4" inert>{fields.length > 0 ? <FieldForm fields={fields} props={sampleProps} onChange={updateSample} facts={facts.data ?? []} theme={theme.data?.tokens ?? null} /> : <p className="text-soft">Add a field to see the form.</p>}</div></div></section>
      </div>
    </Modal>
  );
}
