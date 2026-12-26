/** Field validation, default hydration, fact resolution, readable diffs and the manifest loader. */
import {
  keySchema, mediaRefSchema, siteSchemaManifestSchema,
  type FactValue, type FieldChange, type FieldDef, type Props, type SectionInstance, type SectionSchema, type Seo,
  type SiteSchemaManifest, type ThemeTokens, type ValidationIssue,
} from "./contracts";
import { parseColor } from "./apca";
import { deepEqual, escapePointer, getPointer, hasPointer, isPlainObject, parsePointer, PatchError } from "./patch";
import { isLocalized } from "./i18n";
import { sanitizeBlockTree } from "./blocks";
import { BLOCK_TREE_SECTION, I18N_KEY } from "./contracts";

/**
 * "structure" means the value cannot be stored safely (wrong type, unsafe link, unknown section).
 * "content" means it is unfinished: drafts may keep it, publishing may not.
 */
export interface FieldIssue extends ValidationIssue { level: "structure" | "content" }

const FACT_TOKEN = /\{\{\s*facts\.([a-zA-Z][a-zA-Z0-9_]{0,63})\s*\}\}/g;

/** Site paths, fragments, http(s), mailto and tel. Everything else, `javascript:` included, is refused. */
export function isSafeUrl(url: string): boolean {
  if (/[\u0000-\u0020\u007f\\]/.test(url)) return false;
  return /^(?:\/(?!\/)|#|\?|https?:\/\/[^/]|mailto:|tel:)/i.test(url);
}

/** Images load from this site or over https only. */
export function isSafeMediaUrl(url: string): boolean {
  return /^(?:\/(?!\/)|https:\/\/[^/])/i.test(url) && !/[\u0000-\u0020\u007f\\"'<>]/.test(url);
}

function isBlank(value: unknown): boolean {
  if (value === undefined || value === "" || value === false) return true;
  if (Array.isArray(value)) return value.length === 0;
  return isPlainObject(value) && Object.values(value).every(isBlank);
}

function checkValue(field: FieldDef, value: unknown, path: string, out: FieldIssue[]): void {
  const add = (level: FieldIssue["level"], message: string, at = path): void => {
    out.push({ path: at, message, level });
  };
  const name = field.label;
  if (value === undefined) {
    if (field.required) add("content", `${name} is required.`);
    return;
  }
  if ((field.type === "text" || field.type === "textarea" || field.type === "markdown") && isLocalized(value)) {
    // Each translation obeys the same rules; the default locale decides "required".
    const entries = Object.entries(value[I18N_KEY]);
    if (entries.length === 0 && field.required) add("content", `${name} is required.`);
    for (const [code, text] of entries) checkValue({ ...field, label: `${name} (${code})`, required: false }, text, `${path}/${escapePointer(I18N_KEY)}/${code}`, out);
    return;
  }
  switch (field.type) {
    case "text":
    case "textarea":
    case "markdown":
    case "url":
    case "select":
    case "color":
    case "fact_ref": {
      if (typeof value !== "string") return add("structure", `${name} must be text.`);
      if (value === "" || (field.required && value.trim() === "")) {
        if (field.required) add("content", `${name} is required.`);
        return;
      }
      if (field.type === "select") {
        if (!field.options?.some((option) => option.value === value)) add("structure", `${name} must be one of the listed options.`);
        return;
      }
      if (field.type === "color") {
        if (!parseColor(value)) add("structure", `${name} must be a color such as #1D4ED8.`);
        return;
      }
      if (field.type === "fact_ref") {
        if (!keySchema.safeParse(value).success) add("structure", `${name} must be a fact key.`);
        return;
      }
      if (field.type === "url" && !/^\{\{\s*facts\./.test(value) && !isSafeUrl(value)) {
        return add("structure", `${name} must be a site path, an https link, mailto: or tel:.`);
      }
      if (field.min !== undefined && value.length < field.min) add("content", `${name} needs at least ${field.min} characters.`);
      if (field.max !== undefined && value.length > field.max) add("content", `${name} is ${value.length} characters; the limit is ${field.max}.`);
      return;
    }
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return add("structure", `${name} must be a number.`);
      if (field.min !== undefined && value < field.min) add("content", `${name} must be ${field.min} or more.`);
      if (field.max !== undefined && value > field.max) add("content", `${name} must be ${field.max} or less.`);
      return;
    case "boolean":
      if (typeof value !== "boolean") add("structure", `${name} must be on or off.`);
      return;
    case "media": {
      const parsed = mediaRefSchema.safeParse(value);
      if (!parsed.success) return add("structure", `${name} must be a media reference with url and alt.`);
      if (parsed.data.url === "") {
        if (field.required) add("content", `${name} is required.`);
      } else if (!isSafeMediaUrl(parsed.data.url)) {
        add("structure", `${name} must point to a site path or an https link.`, `${path}/url`);
      }
      return;
    }
    case "array": {
      if (!Array.isArray(value)) return add("structure", `${name} must be a list.`);
      if (field.required && value.length === 0) add("content", `${name} needs at least one entry.`);
      else if (field.min !== undefined && value.length > 0 && value.length < field.min) add("content", `${name} needs at least ${field.min} entries.`);
      if (field.max !== undefined && value.length > field.max) add("content", `${name} has ${value.length} entries; the limit is ${field.max}.`);
      const { item } = field;
      if (item) value.forEach((entry, i) => checkValue({ ...item, label: `${item.label} ${i + 1}`, required: item.required ?? item.type === "object" }, entry ?? null, `${path}/${i}`, out));
      return;
    }
    case "object":
      if (!isPlainObject(value)) return add("structure", `${name} must be a group of fields.`);
      // An optional group left empty (a second button, say) is unset, not invalid.
      if (!field.required && isBlank(value)) return;
      checkFields(field.fields ?? [], value, path, out, `${name}: `);
  }
}

function checkFields(fields: FieldDef[], data: Props, basePath: string, out: FieldIssue[], prefix = ""): void {
  for (const field of fields) {
    checkValue(prefix ? { ...field, label: `${prefix}${field.label}` } : field, data[field.key], `${basePath}/${escapePointer(field.key)}`, out);
  }
  const known = new Set(fields.map((field) => field.key));
  for (const key of Object.keys(data)) {
    if (!known.has(key) && data[key] !== undefined) {
      out.push({ path: `${basePath}/${escapePointer(key)}`, message: `"${key}" is not a declared field.`, level: "content" });
    }
  }
}

/** Like validateFields, with each issue graded as structural or unfinished content. */
export function inspectFields(fields: FieldDef[], data: Props, basePath = ""): FieldIssue[] {
  const out: FieldIssue[] = [];
  checkFields(fields, data, basePath, out);
  return out;
}

export function validateFields(fields: FieldDef[], data: Props, basePath = ""): ValidationIssue[] {
  return inspectFields(fields, data, basePath).map(({ path, message }) => ({ path, message }));
}

/** Validates sections against their declared types. `allowed` limits which types a page accepts. */
export function inspectSections(sections: SectionInstance[], schemas: SectionSchema[], allowed?: string[]): FieldIssue[] {
  const byType = new Map(schemas.map((schema) => [schema.type, schema]));
  return sections.flatMap((section, i): FieldIssue[] => {
    const schema = byType.get(section.type);
    const path = `/sections/${i}`;
    if (!schema) return [{ path: `${path}/type`, message: `"${section.type}" is not a declared section type.`, level: "structure" }];
    let issues: FieldIssue[];
    if (section.type === BLOCK_TREE_SECTION) {
      // Tier B: the tree is checked by the block sanitizer, every other prop by its field definition.
      const { tree, ...rest } = section.props;
      issues = inspectFields(schema.fields.filter((field) => field.key !== "tree"), rest, `${path}/props`);
      const checked = sanitizeBlockTree(tree);
      if (!checked.ok) issues.push(...checked.issues.map((issue) => ({ path: `${path}/props/tree${issue.path}`, message: issue.message, level: "structure" as const })));
    } else issues = inspectFields(schema.fields, section.props, `${path}/props`);
    if (allowed && !allowed.includes(section.type)) {
      issues.push({ path: `${path}/type`, message: `${schema.label} is not allowed on this page.`, level: "structure" });
    }
    for (const pointer of Object.keys(section.bindings ?? {})) {
      if (!hasPointer(section.props, pointer) || pointer === "") {
        issues.push({ path: `${path}/bindings/${escapePointer(pointer)}`, message: `Binding ${pointer} does not match a field.`, level: "content" });
      }
    }
    return issues;
  });
}

export function duplicateIds(sections: SectionInstance[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { id } of sections) (seen.has(id) ? repeated : seen).add(id);
  return [...repeated];
}

function emptyValue(field: FieldDef, fresh: boolean): unknown {
  if (field.default !== undefined) return structuredClone(field.default);
  switch (field.type) {
    case "number": return field.min ?? 0;
    case "boolean": return false;
    case "color": return "#000000";
    case "media": return { url: "", alt: "" };
    case "select": return field.options?.[0]?.value ?? "";
    case "object": return hydrate(field.fields ?? [], undefined, fresh);
    case "array": {
      const { item } = field;
      return fresh && field.required && item ? Array.from({ length: field.min ?? 1 }, () => emptyValue(item, fresh)) : [];
    }
    default: return "";
  }
}

function hydrateValue(field: FieldDef, value: unknown, fresh: boolean): unknown {
  if (value === undefined) return emptyValue(field, fresh);
  if (field.type === "object" && isPlainObject(value)) return hydrate(field.fields ?? [], value, fresh);
  if (field.type === "array" && Array.isArray(value) && field.item) {
    const { item } = field;
    return value.map((entry) => hydrateValue(item, entry, fresh));
  }
  return structuredClone(value);
}

function hydrate(fields: FieldDef[], data: Props | undefined, fresh: boolean): Props {
  return Object.fromEntries(fields.map((field) => [field.key, hydrateValue(field, data?.[field.key], fresh)]));
}

/**
 * Returns every declared field, filled from `data`, then the field default, then an empty value.
 * Undeclared keys are dropped. Called without data, required lists start with their minimum number of entries.
 */
export function hydrateDefaults(fields: FieldDef[], data?: Props): Props {
  return hydrate(fields, data, data === undefined);
}

/** Fills only fields that declare a default, leaving everything else exactly as sent. */
export function applyDeclaredDefaults(fields: FieldDef[], data: Props): Props {
  const out: Props = structuredClone(data);
  for (const field of fields) {
    const value = out[field.key];
    if (value === undefined && field.default !== undefined) out[field.key] = structuredClone(field.default);
    else if (field.type === "object" && field.fields && isPlainObject(value)) out[field.key] = applyDeclaredDefaults(field.fields, value);
  }
  return out;
}

/* ---------------------------- facts ---------------------------- */

/** Replaces `{{facts.key}}` tokens. Unknown keys are left in place so the policy report can point at them. */
export function resolveText(text: string, facts: Record<string, FactValue>): string {
  return text.replace(FACT_TOKEN, (token, key: string) => (Object.hasOwn(facts, key) ? String(facts[key]) : token));
}

function resolveValue(value: unknown, facts: Record<string, FactValue>): unknown {
  if (typeof value === "string") return value.includes("{{") ? resolveText(value, facts) : value;
  if (Array.isArray(value)) return value.map((item) => resolveValue(item, facts));
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveValue(item, facts)]));
  return value;
}

function bindValue(props: Props, pointer: string, fact: FactValue): void {
  try {
    const tokens = parsePointer(pointer);
    const last = tokens.pop();
    if (last === undefined) return;
    const current = getPointer(props, pointer);
    const parent = getPointer(props, tokens.map((token) => `/${escapePointer(token)}`).join(""));
    // A bound text field stays text, so numeric facts render in string fields.
    const next = typeof current === "string" ? String(fact) : fact;
    if (Array.isArray(parent)) parent[Number(last)] = next;
    else if (isPlainObject(parent)) parent[last] = next;
  } catch (error) {
    if (!(error instanceof PatchError)) throw error;
  }
}

export function resolveSections(sections: SectionInstance[], facts: Record<string, FactValue>): SectionInstance[] {
  return sections.map((section) => {
    const props = resolveValue(section.props, facts) as Props;
    for (const [pointer, key] of Object.entries(section.bindings ?? {})) {
      const fact = Object.hasOwn(facts, key) ? facts[key] : undefined;
      if (fact !== undefined) bindValue(props, pointer, fact);
    }
    return { ...section, props };
  });
}

export function resolveSeo(seo: Seo, facts: Record<string, FactValue>): Seo {
  return { ...seo, title: resolveText(seo.title, facts), description: resolveText(seo.description, facts) };
}

/** Calls `visit` for every declared value in a tree, depth first. */
export function walkFields(fields: FieldDef[], data: Props, path: string, visit: (field: FieldDef, value: unknown, path: string) => void): void {
  const step = (field: FieldDef, value: unknown, at: string): void => {
    visit(field, value, at);
    if (field.type === "object" && isPlainObject(value)) walkFields(field.fields ?? [], value, at, visit);
    else if (field.type === "array" && Array.isArray(value) && field.item) {
      const { item } = field;
      value.forEach((entry, i) => step(item, entry, `${at}/${i}`));
    }
  };
  for (const field of fields) step(field, data[field.key], `${path}/${escapePointer(field.key)}`);
}

export interface FactUse { key: string; path: string }

/** Every fact a set of sections relies on, through tokens, bindings and fact_ref fields. */
export function collectFactRefs(sections: SectionInstance[], schemas: SectionSchema[], seo?: Seo): FactUse[] {
  const uses: FactUse[] = [];
  const scan = (value: unknown, path: string): void => {
    if (typeof value === "string") for (const match of value.matchAll(FACT_TOKEN)) uses.push({ key: match[1] ?? "", path });
    else if (Array.isArray(value)) value.forEach((item, i) => scan(item, `${path}/${i}`));
    else if (isPlainObject(value)) for (const [key, item] of Object.entries(value)) scan(item, `${path}/${escapePointer(key)}`);
  };
  sections.forEach((section, i) => {
    const base = `/sections/${i}`;
    scan(section.props, `${base}/props`);
    for (const [pointer, key] of Object.entries(section.bindings ?? {})) uses.push({ key, path: `${base}/props${pointer}` });
    const schema = schemas.find((entry) => entry.type === section.type);
    if (schema) {
      walkFields(schema.fields, section.props, `${base}/props`, (field, value, path) => {
        if (field.type === "fact_ref" && typeof value === "string" && value) uses.push({ key: value, path });
      });
    }
  });
  if (seo) {
    scan(seo.title, "/seo/title");
    scan(seo.description, "/seo/description");
  }
  return uses;
}

/* ---------------------------- readable diffs ---------------------------- */

const lower = (label: string) => (/^[A-Z][a-z]/.test(label) ? label.charAt(0).toLowerCase() + label.slice(1) : label);

function change(path: string, label: string, before: unknown, after: unknown): FieldChange {
  if (before === undefined) return { path, label, kind: "added", after };
  if (after === undefined) return { path, label, kind: "removed", before };
  return { path, label, kind: "changed", before, after };
}

function diffValue(field: FieldDef, before: unknown, after: unknown, path: string, label: string, out: FieldChange[]): void {
  if (deepEqual(before, after)) return;
  if (field.type === "object" && isPlainObject(before) && isPlainObject(after)) {
    out.push(...diffFields(field.fields ?? [], before, after, path, label));
    return;
  }
  if (field.type === "array" && Array.isArray(before) && Array.isArray(after) && field.item) {
    const { item } = field;
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      diffValue(item, before[i], after[i], `${path}/${i}`, `${label}, ${lower(item.label)} ${i + 1}`, out);
    }
    return;
  }
  out.push(change(path, label, before, after));
}

/** Compares two data objects field by field, with labels an editor recognises. */
export function diffFields(fields: FieldDef[], before: Props, after: Props, basePath = "", label = ""): FieldChange[] {
  const out: FieldChange[] = [];
  const name = (text: string) => (label ? `${label} ${lower(text)}` : text);
  for (const field of fields) diffValue(field, before[field.key], after[field.key], `${basePath}/${escapePointer(field.key)}`, name(field.label), out);
  const declared = new Set(fields.map((field) => field.key));
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!declared.has(key) && !deepEqual(before[key], after[key])) out.push(change(`${basePath}/${escapePointer(key)}`, name(key), before[key], after[key]));
  }
  return out;
}

export function diffSections(before: SectionInstance[], after: SectionInstance[], schemas: SectionSchema[]): FieldChange[] {
  const out: FieldChange[] = [];
  const labelOf = (type: string) => schemas.find((schema) => schema.type === type)?.label ?? type;
  const old = new Map(before.map((section, i) => [section.id, { section, i }]));
  const kept = new Set(after.map((section) => section.id));
  before.forEach((section, i) => {
    if (!kept.has(section.id)) out.push(change(`/sections/${i}`, `${labelOf(section.type)} section`, section, undefined));
  });
  after.forEach((section, i) => {
    const path = `/sections/${i}`;
    const previous = old.get(section.id)?.section;
    const label = labelOf(section.type);
    if (!previous) {
      out.push(change(path, `${label} section`, undefined, section));
    } else if (previous.type !== section.type) {
      out.push(change(path, `${label} section`, previous, section));
    } else {
      const fields = schemas.find((schema) => schema.type === section.type)?.fields ?? [];
      out.push(...diffFields(fields, previous.props, section.props, `${path}/props`, label));
      if (!deepEqual(previous.bindings ?? {}, section.bindings ?? {})) {
        out.push(change(`${path}/bindings`, `${label} linked facts`, previous.bindings ?? {}, section.bindings ?? {}));
      }
    }
  });
  const oldOrder = before.map((section) => section.id).filter((id) => kept.has(id));
  const newOrder = after.map((section) => section.id).filter((id) => old.has(id));
  if (!deepEqual(oldOrder, newOrder)) out.push(change("/sections", "Section order", oldOrder, newOrder));
  return out;
}

export interface PageContent { title: string; seo: Seo; sections: SectionInstance[] }

const SEO_LABELS: Record<keyof Seo, string> = {
  title: "Search title", description: "Search description", ogImage: "Share image", noindex: "Hidden from search",
};

function diffLabels(before: object, after: object, labels: Record<string, string>, basePath: string): FieldChange[] {
  const a = before as Record<string, unknown>;
  const b = after as Record<string, unknown>;
  return Object.entries(labels).flatMap(([key, label]) => (deepEqual(a[key], b[key]) ? [] : [change(`${basePath}/${key}`, label, a[key], b[key])]));
}

export function diffPage(before: PageContent, after: PageContent, schemas: SectionSchema[]): FieldChange[] {
  return [
    ...diffLabels(before, after, { title: "Page title" }, ""),
    ...diffLabels(before.seo, after.seo, SEO_LABELS, "/seo"),
    ...diffSections(before.sections, after.sections, schemas),
  ];
}

const THEME_LABELS: Record<keyof ThemeTokens, string> = {
  canvas: "Canvas color", surface: "Surface color", ink: "Text color", muted: "Muted text color", accent: "Accent color",
  accentInk: "Button label color", border: "Border color", radius: "Corner radius", fontDisplay: "Display font", fontBody: "Body font",
};
export function diffTheme(before: ThemeTokens, after: ThemeTokens): FieldChange[] {
  return diffLabels(before, after, THEME_LABELS, "");
}

export function diffPost(before: object, after: object): FieldChange[] {
  const seo = (doc: object): object => {
    const value = (doc as { seo?: unknown }).seo;
    return isPlainObject(value) ? value : {};
  };
  return [
    ...diffLabels(before, after, { slug: "Address", title: "Title", excerpt: "Excerpt", body: "Body", cover: "Cover image", tags: "Tags", author: "Author" }, ""),
    ...diffLabels(seo(before), seo(after), SEO_LABELS, "/seo"),
  ];
}

/* ---------------------------- manifest loader ---------------------------- */

/** Checks rules the Zod shape cannot express: required companions, duplicate keys, usable defaults. */
export function checkFieldDefs(fields: FieldDef[], basePath = "/fields", depth = 0): ValidationIssue[] {
  if (depth > 8) return [{ path: basePath, message: "Fields are nested more than 8 levels deep." }];
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  const check = (field: FieldDef, path: string): void => {
    if (["constructor", "prototype"].includes(field.key)) issues.push({ path: `${path}/key`, message: `"${field.key}" is a reserved key.` });
    if (field.type === "select" && !field.options?.length) issues.push({ path: `${path}/options`, message: `${field.label}: a select needs options.` });
    if (field.type === "object") {
      if (!field.fields?.length) issues.push({ path: `${path}/fields`, message: `${field.label}: a group needs fields.` });
      else issues.push(...checkFieldDefs(field.fields, `${path}/fields`, depth + 1));
    }
    if (field.type === "array") {
      if (!field.item) issues.push({ path: `${path}/item`, message: `${field.label}: a list needs an item definition.` });
      else if (depth > 8) issues.push({ path, message: "Fields are nested more than 8 levels deep." });
      else check(field.item, `${path}/item`);
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      issues.push({ path: `${path}/min`, message: `${field.label}: min is larger than max.` });
    }
    if (field.default !== undefined) {
      const found: FieldIssue[] = [];
      checkValue(field, field.default, `${path}/default`, found);
      issues.push(...found.map(({ path: at, message }) => ({ path: at, message: `Default value: ${message}` })));
    }
  };
  fields.forEach((field, i) => {
    const path = `${basePath}/${i}`;
    if (seen.has(field.key)) issues.push({ path: `${path}/key`, message: `"${field.key}" is used twice.` });
    seen.add(field.key);
    check(field, path);
  });
  return issues;
}

function repeated(values: string[]): string[] {
  return [...new Set(values.filter((value, i) => values.indexOf(value) !== i))];
}

/** Turns Zod issues into RFC 6901 paths. */
export function zodIssues(error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): ValidationIssue[] {
  return error.issues.slice(0, 50).map((issue) => ({
    path: issue.path.map((part) => `/${escapePointer(String(part))}`).join(""),
    message: issue.message,
  }));
}

export type ManifestResult = { ok: true; manifest: SiteSchemaManifest; issues: [] } | { ok: false; issues: ValidationIssue[] };

/** Loads and fully checks a sektor.schema.json document. */
export function loadManifest(input: unknown): ManifestResult {
  const parsed = siteSchemaManifestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: zodIssues(parsed.error) };
  const manifest = parsed.data;
  const issues: ValidationIssue[] = [];
  const facts = Object.fromEntries(manifest.facts.map((fact) => [fact.key, fact.value]));
  for (const key of repeated(manifest.facts.map((fact) => fact.key))) issues.push({ path: "/facts", message: `Fact "${key}" is declared twice.` });
  manifest.facts.forEach((fact, i) => {
    const message = checkFact(fact);
    if (message) issues.push({ path: `/facts/${i}/value`, message });
  });
  for (const type of repeated(manifest.sections.map((section) => section.type))) issues.push({ path: "/sections", message: `Section "${type}" is declared twice.` });
  for (const slug of repeated(manifest.pages.map((page) => page.slug))) issues.push({ path: "/pages", message: `Page "${slug}" is declared twice.` });
  if (!manifest.pages.some((page) => page.slug === "home")) issues.push({ path: "/pages", message: 'A page with the slug "home" is required.' });
  manifest.sections.forEach((section, i) => issues.push(...checkFieldDefs(section.fields, `/sections/${i}/fields`)));
  if (issues.length === 0) {
    manifest.pages.forEach((page, i) => {
      const base = `/pages/${i}`;
      for (const type of page.allowedSections ?? []) {
        if (!manifest.sections.some((section) => section.type === type)) issues.push({ path: `${base}/allowedSections`, message: `"${type}" is not a declared section type.` });
      }
      for (const id of duplicateIds(page.sections)) issues.push({ path: `${base}/sections`, message: `Section id "${id}" is used twice.` });
      issues.push(...inspectSections(page.sections, manifest.sections, page.allowedSections).map(({ path, message }) => ({ path: base + path, message })));
      for (const use of collectFactRefs(page.sections, manifest.sections, page.seo)) {
        if (!Object.hasOwn(facts, use.key)) issues.push({ path: base + use.path, message: `Fact "${use.key}" is not declared.` });
      }
    });
  }
  return issues.length ? { ok: false, issues } : { ok: true, manifest, issues: [] };
}

/** Null when the value fits the declared type; otherwise the reason. */
export function checkFact(fact: { label: string; type: "text" | "number" | "boolean" | "url"; value: FactValue }): string | null {
  const { value, type, label } = fact;
  if (type === "number") return typeof value === "number" && Number.isFinite(value) ? null : `${label} must be a number.`;
  if (type === "boolean") return typeof value === "boolean" ? null : `${label} must be true or false.`;
  if (typeof value !== "string") return `${label} must be text.`;
  if (type === "url") return isSafeUrl(value) ? null : `${label} must be a site path or an https link.`;
  // Text facts can be used inside link fields, so script URLs are refused here too.
  return /^\s*(?:javascript|data|vbscript):/i.test(value) ? `${label} cannot be a script link.` : null;
}
