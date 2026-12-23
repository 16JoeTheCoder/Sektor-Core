import { apcaContrast, hydrateDefaults, type FactRecord, type FieldDef, type Props, type ThemeTokens } from "@sektor/core";
import { ChevronRight, ImagePlus, Link2Off, Plus, Trash2, Variable } from "lucide-react";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { isRecord, media as readMedia } from "../../components/props";
import { encode, getAt, remapBindings, setAt } from "../lib/pointer";
import { plural, preview } from "../lib/format";
import { Badge, Button, cx, Field, IconButton } from "../ui/kit";
import { FormContext, useForm, type FormContextValue, type FormState } from "./context";
import { MediaPicker } from "./MediaPicker";
import { SortableList } from "./SortableList";

interface ControlProps { def: FieldDef; pointer: string }
const text = (value: unknown) => (typeof value === "string" ? value : value === undefined || value === null ? "" : String(value));
const HEX = /^#[0-9a-f]{6}$/i;
const THEME_COLORS = ["canvas", "surface", "ink", "muted", "accent", "accentInk", "border"] as const;
const isThemeColor = (key: string | undefined): key is (typeof THEME_COLORS)[number] => THEME_COLORS.some((name) => name === key);

export function LcBadge({ lc, required, against }: { lc: number; required: number; against?: string }) {
  const value = Math.abs(Math.round(lc));
  const pass = value >= required;
  return <Badge tone={pass ? "ok" : "warn"}><span className="num">Lc {value}</span>{against && <span className="font-normal">on {against}</span>}<span className="sr-only">{pass ? "passes" : `needs ${required}`}</span></Badge>;
}

/** Pills that put a fact into the field: either a token inside the text or a binding of the whole value. */
function FactPills({ def, pointer, onInsert }: ControlProps & { onInsert?: (token: string) => void }) {
  const form = useForm();
  const [replace, setReplace] = useState(!onInsert);
  if (form.facts.length === 0) return <p className="text-xs text-dim">No facts yet. Add some in Settings.</p>;
  const usable = def.type === "number" ? form.facts.filter((fact) => typeof fact.value === "number") : def.type === "boolean" ? form.facts.filter((fact) => typeof fact.value === "boolean") : form.facts;
  return (
    <div className="well grid gap-2 p-2.5">
      {onInsert && (
        <div className="flex gap-1.5" role="group" aria-label="How to use the fact">
          <button type="button" className="chip" aria-pressed={!replace} onClick={() => setReplace(false)}>Insert in text</button>
          <button type="button" className="chip" aria-pressed={replace} onClick={() => setReplace(true)}>Replace whole value</button>
        </div>
      )}
      {usable.length === 0 && <p className="text-xs text-dim">No facts hold a {def.type === "boolean" ? "yes or no value" : "number"}.</p>}
      <div className="flex flex-wrap gap-1.5">
        {usable.map((fact) => (
          <button key={fact.key} type="button" className="chip num max-w-full" title={`${fact.label}: ${String(fact.value)}`}
            onClick={() => (replace || !onInsert ? form.update((state) => ({ ...state, bindings: { ...state.bindings, [pointer]: fact.key } })) : onInsert(`{{facts.${fact.key}}}`))}>
            <span className="truncate">{`{{facts.${fact.key}}}`}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Frame({ def, pointer, id, children, onInsert, trailing, counter }: ControlProps & { id: string; children: ReactNode; onInsert?: (token: string) => void; trailing?: ReactNode; counter?: ReactNode }) {
  const form = useForm();
  const [open, setOpen] = useState(false);
  const bound = form.bindings[pointer];
  const fact = bound ? form.facts.find((item) => item.key === bound) : undefined;
  const canBind = form.bindable && !form.disabled;
  const unbind = () => form.update((state) => ({ ...state, bindings: Object.fromEntries(Object.entries(state.bindings).filter(([key]) => key !== pointer)) }));
  return (
    <Field label={def.label} id={id} error={form.errors[pointer]} hint={def.help}
      trailing={<span className="flex items-center gap-1.5">{counter}{trailing}{canBind && !bound && <IconButton label={`Use a fact in ${def.label}`} icon={Variable} className="-my-1.5 size-7!" aria-expanded={open} onClick={() => setOpen(!open)} />}</span>}>
      {bound ? (
        <div className="flex min-h-9.5 items-center gap-2 rounded-lg border border-accent/50 py-1 pr-1 pl-3" style={{ background: "var(--adm-accent-soft)" }} data-testid={`field-${pointer}`}>
          <Variable size={15} className="shrink-0 text-sky" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[0.8125rem]">{fact?.label ?? bound}{fact && <span className="num ml-2 text-soft">{preview(fact.value, 40)}</span>}</span>
          {canBind && <Button size="sm" variant="ghost" icon={Link2Off} onClick={unbind}>Unlink</Button>}
        </div>
      ) : children}
      {open && !bound && <FactPills def={def} pointer={pointer} onInsert={onInsert ? (token) => onInsert(token) : undefined} />}
    </Field>
  );
}

function useValue(pointer: string): [unknown, (value: unknown) => void] {
  const form = useForm();
  return [getAt(form.props, pointer), (value) => form.update((state) => ({ ...state, props: setAt(state.props, pointer, value) }))];
}

function TextControl({ def, pointer }: ControlProps) {
  const form = useForm();
  const id = useId();
  const [value, set] = useValue(pointer);
  const current = text(value);
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const insert = (token: string) => {
    const node = input.current;
    const start = node?.selectionStart ?? current.length;
    const end = node?.selectionEnd ?? current.length;
    set(current.slice(0, start) + token + current.slice(end));
    requestAnimationFrame(() => { node?.focus(); node?.setSelectionRange(start + token.length, start + token.length); });
  };
  const long = def.type === "textarea" || def.type === "markdown";
  const near = def.max !== undefined && current.length > def.max * 0.8;
  const shared = {
    id, ref: input, value: current, disabled: form.disabled, placeholder: def.placeholder, className: cx("input", def.type === "markdown" && "font-mono !text-[0.8125rem] !leading-6"), "data-testid": `field-${pointer}`,
    "aria-invalid": form.errors[pointer] !== undefined, "aria-required": def.required, onChange: (event: { target: { value: string } }) => set(event.target.value),
  };
  return (
    <Frame def={def} pointer={pointer} id={id} onInsert={insert} counter={near && <span className={cx("num text-2xs", current.length > (def.max ?? 0) ? "text-warn" : "text-dim")}>{current.length}/{def.max}</span>}>
      {long ? <textarea {...shared} rows={def.type === "markdown" ? 14 : Math.min(8, Math.max(3, Math.ceil(current.length / 46)))} /> : <input {...shared} type="text" inputMode={def.type === "url" ? "url" : undefined} spellCheck={def.type !== "url"} />}
    </Frame>
  );
}

function NumberControl({ def, pointer }: ControlProps) {
  const form = useForm();
  const id = useId();
  const [value, set] = useValue(pointer);
  return (
    <Frame def={def} pointer={pointer} id={id}>
      <input id={id} type="number" className="input num" data-testid={`field-${pointer}`} disabled={form.disabled} min={def.min} max={def.max} step="any" value={typeof value === "number" ? value : ""} placeholder={def.placeholder}
        onChange={(event) => set(Number.isNaN(event.target.valueAsNumber) ? undefined : event.target.valueAsNumber)} />
    </Frame>
  );
}

function BooleanControl({ def, pointer }: ControlProps) {
  const form = useForm();
  const id = useId();
  const [value, set] = useValue(pointer);
  if (form.bindings[pointer]) return <Frame def={def} pointer={pointer} id={id}>{null}</Frame>;
  return (
    <div className="flex min-h-9 items-center justify-between gap-4">
      <label htmlFor={id} className="label flex-1">{def.label}{def.help && <span className="block text-xs font-normal text-dim">{def.help}</span>}</label>
      <input id={id} type="checkbox" role="switch" className="switch" data-testid={`field-${pointer}`} disabled={form.disabled} checked={value === true} onChange={(event) => set(event.target.checked)} />
    </div>
  );
}

function SelectControl({ def, pointer }: ControlProps) {
  const form = useForm();
  const id = useId();
  const [value, set] = useValue(pointer);
  const facts = def.type === "fact_ref";
  const options = facts ? form.facts.map((fact) => ({ value: fact.key, label: `${fact.label}: ${preview(fact.value, 40)}` })) : (def.options ?? []);
  const current = text(value);
  if (!facts && options.length > 0 && options.length <= 3) {
    return (
      <Field label={def.label} hint={def.help} error={form.errors[pointer]}>
        <div role="group" aria-label={def.label} data-testid={`field-${pointer}`} className="well flex gap-0.5 p-0.5">
          {options.map((option) => <button key={option.value} type="button" disabled={form.disabled} aria-pressed={current === option.value} onClick={() => set(option.value)} className={cx("min-h-8 min-w-0 flex-1 rounded-md px-2 text-[0.8125rem] font-medium transition-colors", current === option.value ? "bg-accent text-accent-ink" : "text-dim hover:text-ink")}>{option.label}</button>)}
        </div>
      </Field>
    );
  }
  return (
    <Field label={def.label} id={id} hint={def.help} error={form.errors[pointer]}>
      <select id={id} className="input" data-testid={`field-${pointer}`} disabled={form.disabled} value={current} onChange={(event) => set(event.target.value)}>
        {(!def.required || !options.some((option) => option.value === current)) && <option value="">{facts ? "No fact" : "Choose one"}</option>}
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </Field>
  );
}

export function ColorInput({ id, value, onChange, disabled = false, testId, swatches = [], label }: { id?: string; value: string; onChange: (value: string) => void; disabled?: boolean; testId?: string; swatches?: string[]; label: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  return (
    <div className="grid gap-2">
      <div className="flex gap-2">
        <span className="relative size-9.5 shrink-0 overflow-hidden rounded-lg border border-edge focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-sky" style={{ background: HEX.test(value) ? value : "#000" }}>
          <input type="color" aria-label={`Pick ${label}`} disabled={disabled} value={HEX.test(value) ? value : "#000000"} onChange={(event) => { setDraft(null); onChange(event.target.value.toUpperCase()); }} className="absolute -inset-2 size-16 cursor-pointer opacity-0" />
        </span>
        <input id={id} type="text" className="input num uppercase" maxLength={7} spellCheck={false} aria-label={id ? undefined : label} disabled={disabled} data-testid={testId} value={shown} aria-invalid={!HEX.test(shown)}
          onChange={(event) => { const next = event.target.value.trim(); const full = next.startsWith("#") ? next : `#${next}`; if (HEX.test(full)) { setDraft(null); onChange(full.toUpperCase()); } else setDraft(next); }} onBlur={() => setDraft(null)} />
      </div>
      {swatches.length > 0 && <div className="flex flex-wrap gap-1.5">{[...new Set(swatches)].map((color) => <button key={color} type="button" disabled={disabled} aria-label={`Use ${color}`} title={color} onClick={() => { setDraft(null); onChange(color); }} className={cx("size-6 rounded-md border", color.toUpperCase() === value.toUpperCase() ? "border-sky" : "border-edge")} style={{ background: color }} />)}</div>}
    </div>
  );
}

function ColorControl({ def, pointer }: ControlProps) {
  const form = useForm();
  const id = useId();
  const [value, set] = useValue(pointer);
  const current = text(value) || "#000000";
  const pairKey = isThemeColor(def.contrastWith) ? def.contrastWith : "canvas";
  const pair = form.theme?.[pairKey];
  const fieldIsBackground = ["ink", "muted", "accent", "accentInk"].includes(pairKey);
  const lc = pair && HEX.test(current) ? (fieldIsBackground ? apcaContrast(pair, current) : apcaContrast(current, pair)) : null;
  const badge = lc === null ? null : def.contrastWith
    ? <span data-testid={`lc-${pointer}`}><LcBadge lc={lc} required={60} against={fieldIsBackground ? `${pairKey} text` : pairKey} /></span>
    : <span data-testid={`lc-${pointer}`}><Badge><span className="num">Lc {Math.abs(Math.round(lc))}</span><span className="font-normal">on canvas</span></Badge></span>;
  return (
    <Field label={def.label} id={id} hint={def.help} error={form.errors[pointer]} trailing={badge}>
      <ColorInput id={id} label={def.label} value={current} onChange={set} disabled={form.disabled} testId={`field-${pointer}`} swatches={form.theme ? [form.theme.accent, form.theme.surface, form.theme.canvas, form.theme.border, ...(typeof def.default === "string" && HEX.test(def.default) ? [def.default] : [])] : []} />
    </Field>
  );
}

function MediaControl({ def, pointer }: ControlProps) {
  const form = useForm();
  const altId = useId();
  const [value, set] = useValue(pointer);
  const [picking, setPicking] = useState(false);
  const current = isRecord(value) ? value : {};
  const image = readMedia(value);
  return (
    <div className="grid gap-1.5" role="group" aria-label={def.label} data-testid={`field-${pointer}`}>
      <p className="label">{def.label}</p>
      {image ? (
        <div className="well overflow-hidden">
          <button type="button" disabled={form.disabled} onClick={() => setPicking(true)} aria-label={`Replace ${def.label}`} className="checker block w-full"><img src={image.url} alt="" className="h-36 w-full object-cover" style={{ objectPosition: `${(image.focalX ?? 0.5) * 100}% ${(image.focalY ?? 0.5) * 100}%` }} /></button>
          <div className="grid gap-3 p-3">
            <p className="num truncate text-xs text-dim">{image.url}</p>
            <Field label="Alt text" id={altId} error={form.errors[`${pointer}/alt`] ?? (image.alt.trim() ? null : "Describe the image for people who can't see it.")}>
              <input id={altId} className="input" maxLength={300} disabled={form.disabled} data-testid={`field-${pointer}/alt`} value={image.alt} onChange={(event) => set({ ...current, alt: event.target.value })} />
            </Field>
            <div className="flex gap-2"><Button size="sm" disabled={form.disabled} onClick={() => setPicking(true)}>Replace image</Button><Button size="sm" variant="ghost" disabled={form.disabled} onClick={() => set({ url: "", alt: "" })}>Remove</Button></div>
          </div>
        </div>
      ) : (
        <button type="button" disabled={form.disabled} onClick={() => setPicking(true)} className="flex min-h-20 items-center justify-center gap-2.5 rounded-lg border border-dashed border-edge text-[0.8125rem] font-medium text-soft transition-colors hover:border-blue hover:text-ink disabled:opacity-50"><ImagePlus size={18} aria-hidden />Choose an image</button>
      )}
      {form.errors[pointer] && <p role="alert" className="text-xs text-warn">{form.errors[pointer]}</p>}
      {picking && <MediaPicker onClose={() => setPicking(false)} onPick={(next) => { set({ ...next, alt: next.alt || text(current.alt) }); setPicking(false); }} />}
    </div>
  );
}

function ObjectControl({ def, pointer }: ControlProps) {
  return (
    <fieldset className="grid min-w-0 gap-4 rounded-lg border border-line p-3.5 pt-2.5" data-testid={`field-${pointer}`}>
      <legend className="label px-1">{def.label}</legend>
      {(def.fields ?? []).map((field) => <FieldControl key={field.key} def={field} pointer={`${pointer}/${encode(field.key)}`} />)}
    </fieldset>
  );
}

const emptyItem = (item: FieldDef | undefined): unknown => {
  if (!item) return "";
  if (item.type === "object") return hydrateDefaults(item.fields ?? []);
  return hydrateDefaults([{ ...item, key: "value" }]).value ?? "";
};
const itemTitle = (value: unknown, fallback: string): string => {
  if (typeof value === "string" && value) return value;
  if (isRecord(value)) for (const key of ["title", "label", "name", "headline", "value"]) if (typeof value[key] === "string" && value[key] !== "") return value[key];
  return fallback;
};
let itemId = 0;
const freshId = () => `item-${++itemId}`;

function ArrayControl({ def, pointer }: ControlProps) {
  const form = useForm();
  const [value, set] = useValue(pointer);
  const items: unknown[] = Array.isArray(value) ? value : [];
  const ids = useRef<string[]>([]);
  if (ids.current.length !== items.length) ids.current = items.map((_, i) => ids.current[i] ?? freshId());
  const [open, setOpen] = useState<string | null>(null);
  const simple = def.item?.type !== "object";
  const singular = def.item?.label ?? "Item";
  const full = def.max !== undefined && items.length >= def.max;
  const atMinimum = items.length <= (def.min ?? 0);

  const reorder = (order: number[]) => {
    ids.current = order.map((index) => ids.current[index] ?? freshId());
    form.update((state: FormState) => {
      const list = getAt(state.props, pointer);
      return { props: setAt(state.props, pointer, order.map((index) => (Array.isArray(list) ? (list as unknown[])[index] : undefined))), bindings: remapBindings(state.bindings, pointer, order) };
    });
  };
  const add = () => { const id = freshId(); ids.current = [...ids.current, id]; set([...items, emptyItem(def.item)]); setOpen(id); };

  return (
    <div className="grid min-w-0 gap-2" role="group" aria-label={def.label} data-testid={`field-${pointer}`}>
      <div className="flex items-center justify-between"><p className="label">{def.label}</p><span className="num text-xs text-dim">{items.length}{def.max !== undefined && ` of ${def.max}`}</span></div>
      {def.help && <p className="text-xs text-dim">{def.help}</p>}
      {items.length > 0 && (
        <SortableList ids={ids.current} labels={items.map((item, i) => itemTitle(item, `${singular} ${i + 1}`))} onReorder={reorder} disabled={form.disabled} className="grid gap-1.5">
          {(index, handle) => {
            const id = ids.current[index] ?? "";
            const title = itemTitle(items[index], `${singular} ${index + 1}`);
            const remove = <IconButton label={`Remove ${title}`} icon={Trash2} disabled={form.disabled || atMinimum} onClick={() => { const keep = items.map((_, i) => i).filter((i) => i !== index); reorder(keep); }} />;
            if (simple && def.item) return <div className="flex items-end gap-1">{handle.grip}<div className="min-w-0 flex-1"><FieldControl def={{ ...def.item, label: `${singular} ${index + 1}` }} pointer={`${pointer}/${index}`} /></div><div className="flex pb-0.5">{handle.buttons}{remove}</div></div>;
            const expanded = open === id;
            return (
              <div className="well">
                <div className="flex items-center gap-1 py-1 pr-1 pl-1.5">
                  {handle.grip}
                  <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : id)} className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 text-left text-[0.8125rem] font-medium"><ChevronRight size={15} className={cx("shrink-0 text-dim transition-transform", expanded && "rotate-90")} aria-hidden /><span className="truncate">{title}</span></button>
                  {handle.buttons}{remove}
                </div>
                {expanded && <div className="grid gap-4 border-t border-line p-3.5">{(def.item?.fields ?? []).map((field) => <FieldControl key={field.key} def={field} pointer={`${pointer}/${index}/${encode(field.key)}`} />)}</div>}
              </div>
            );
          }}
        </SortableList>
      )}
      {form.errors[pointer] && <p role="alert" className="text-xs text-warn">{form.errors[pointer]}</p>}
      <Button size="sm" icon={Plus} disabled={form.disabled || full} onClick={add} className="justify-self-start">{full ? `${plural(def.max ?? 0, "item")} at most` : `Add ${singular.toLowerCase()}`}</Button>
    </div>
  );
}

export function FieldControl({ def, pointer }: ControlProps) {
  switch (def.type) {
    case "number": return <NumberControl def={def} pointer={pointer} />;
    case "boolean": return <BooleanControl def={def} pointer={pointer} />;
    case "color": return <ColorControl def={def} pointer={pointer} />;
    case "media": return <MediaControl def={def} pointer={pointer} />;
    case "select": case "fact_ref": return <SelectControl def={def} pointer={pointer} />;
    case "array": return <ArrayControl def={def} pointer={pointer} />;
    case "object": return <ObjectControl def={def} pointer={pointer} />;
    default: return <TextControl def={def} pointer={pointer} />;
  }
}

interface FieldFormProps {
  fields: FieldDef[]; props: Props; bindings?: Record<string, string>; onChange: FormContextValue["update"];
  facts: FactRecord[]; theme: ThemeTokens | null; bindable?: boolean; errors?: Record<string, string>; disabled?: boolean;
}
/** Builds the whole form from a FieldDef list. Nothing about a section or module is hard-coded. */
export function FieldForm({ fields, props, bindings, onChange, facts, theme, bindable = false, errors, disabled = false }: FieldFormProps) {
  const value = useMemo<FormContextValue>(() => ({ props, bindings: bindings ?? {}, update: onChange, facts, theme, bindable, errors: errors ?? {}, disabled }), [props, bindings, onChange, facts, theme, bindable, errors, disabled]);
  return <FormContext.Provider value={value}><div className="grid min-w-0 gap-5">{fields.map((field) => <FieldControl key={field.key} def={field} pointer={`/${encode(field.key)}`} />)}</div></FormContext.Provider>;
}
