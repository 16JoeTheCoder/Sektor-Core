/** Token estimates, the L0 site brief, Markdown pages and /llms.txt. */
import {
  BRIEF_TOKEN_BUDGET,
  type FactValue, type FieldDef, type ModuleManifest, type PageSummary, type Props, type SectionInstance, type SectionSchema, type Seo,
} from "./contracts";
import { isPlainObject } from "./patch";

/**
 * Token estimate that leans high: words of up to six letters count as one, longer ones add one per four
 * further letters, digits group in threes and every symbol counts. No tokenizer tables, so it runs anywhere.
 */
export function estimateTokens(text: string): number {
  let total = 0;
  for (const [piece] of text.matchAll(/[A-Za-z]+|\d+|[^\sA-Za-z\d]/gu)) {
    if (/^[A-Za-z]/.test(piece)) total += piece.length <= 6 ? 1 : 1 + Math.ceil((piece.length - 6) / 4);
    else if (/^\d/.test(piece)) total += Math.ceil(piece.length / 3);
    else total += piece.length;
  }
  return total;
}

export interface BriefInput {
  name: string;
  tagline: string;
  pages: Pick<PageSummary, "slug" | "_rev" | "status" | "launchScore" | "hasUnpublishedChanges">[];
  sectionTypes: string[];
  facts: Record<string, FactValue>;
  modules: Pick<ModuleManifest, "slug" | "builtIn" | "enabled" | "recordCount">[];
  posts: number;
  media: number;
  themeRev: number;
  openBranches: string[];
  /** Tokens to leave free for lines the server appends (stock, locales, Sectors). */
  reserve?: number;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

function shorten(items: string[], keep: number): string {
  if (items.length === 0) return "none";
  const shown = items.slice(0, keep).join(", ");
  return items.length > keep ? `${shown}${keep > 0 ? ", " : ""}${items.length - keep} more` : shown;
}

/** One line per topic, shortened evenly until the whole brief fits in 380 tokens. */
export function compileBrief(input: BriefInput): string {
  const pages = input.pages.map((page) => `${page.slug} r${page._rev} ${page.status === "published" ? (page.hasUnpublishedChanges ? "live+draft" : "live") : "draft"} ${page.launchScore}`);
  const facts = Object.entries(input.facts).map(([key, value]) => `${key}=${clip(String(value), 24)}`);
  const custom = input.modules.filter((module) => !module.builtIn && module.enabled).map((module) => `${module.slug} ${module.recordCount}`);
  const build = (keep: number) => [
    `# ${clip(input.name, 60)}`,
    keep > 2 ? clip(input.tagline, 120) : "",
    `Pages (slug rev state score): ${shorten(pages, keep)}`,
    `Sections: ${shorten(input.sectionTypes, keep + 2)}`,
    `Facts: ${shorten(facts, keep)}`,
    `Custom modules: ${shorten(custom, keep)}`,
    `Posts ${input.posts}, media ${input.media}, theme r${input.themeRev}, branches: ${shorten(input.openBranches, Math.min(keep, 4))}`,
    "Read a target with cms_read. Change it with cms_patch: send its _rev and JSON Patch ops. Use dryRun first, publish to go live.",
    "Facts appear in text as {{facts.key}}; change them with cms_memory update_fact.",
    "Finish with cms_verify. Undo with cms_memory flight_rollback.",
  ].filter(Boolean).join("\n");
  for (let keep = 24; keep > 0; keep--) {
    const text = build(keep);
    if (estimateTokens(text) <= BRIEF_TOKEN_BUDGET - (input.reserve ?? 0)) return text;
  }
  return build(0);
}

/* ---------------------------- Markdown ---------------------------- */

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const absolute = (href: string, origin: string) => (href.startsWith("/") ? origin + href : href);
const TITLE_KEYS = ["headline", "title", "name", "heading"];

function inline(field: FieldDef, value: unknown, origin: string): string {
  if (field.type === "media" && isPlainObject(value)) {
    return str(value.url) ? `![${str(value.alt).replace(/[[\]]/g, "")}](${absolute(str(value.url), origin)})` : "";
  }
  if (field.type === "object" && isPlainObject(value)) {
    const label = str(value.label);
    const href = str(value.href) || str(value.url);
    if (href) return `[${label || href}](${absolute(href, origin)})`;
    return (field.fields ?? []).map((entry) => inline(entry, value[entry.key], origin)).filter(Boolean).join(" ");
  }
  if (field.type === "url") return str(value) ? `<${absolute(str(value), origin)}>` : "";
  if (field.type === "number") return typeof value === "number" ? String(value) : "";
  return ["text", "textarea", "markdown"].includes(field.type) ? str(value) : "";
}

function listItem(item: FieldDef, value: unknown, origin: string): string {
  if (item.type !== "object" || !isPlainObject(value)) return `- ${inline(item, value, origin)}`;
  const fields = item.fields ?? [];
  const titleField = fields.find((field) => TITLE_KEYS.includes(field.key) && str(value[field.key]));
  const nested: string[] = [];
  const parts: string[] = [];
  for (const field of fields) {
    if (field === titleField) continue;
    const entry = value[field.key];
    if (field.type === "array" && Array.isArray(entry) && field.item) {
      const { item: inner } = field;
      nested.push(...entry.map((line) => `  ${listItem(inner, line, origin)}`));
    } else {
      const text = inline(field, entry, origin);
      if (text) parts.push(text);
    }
  }
  const head = titleField ? `**${str(value[titleField.key])}**` : "";
  const text = parts.reduce((all, part) => (all && /[\p{L}\p{N}]$/u.test(all) && /^\p{Lu}/u.test(part) ? `${all}. ${part}` : `${all} ${part}`), "").trim();
  return [`- ${[head, text].filter(Boolean).join(": ")}`, ...nested].join("\n");
}

function sectionToMarkdown(section: SectionInstance, schema: SectionSchema | undefined, level: number, origin: string): string {
  const props: Props = section.props;
  if (!schema) return "";
  const titleField = schema.fields.find((field) => TITLE_KEYS.includes(field.key) && str(props[field.key]));
  const blocks: string[] = [];
  if (titleField) blocks.push(`${"#".repeat(level)} ${str(props[titleField.key])}`);
  for (const field of schema.fields) {
    const value = props[field.key];
    if (field === titleField || field.key === "eyebrow" || field.type === "number") continue;
    if (field.type === "array" && Array.isArray(value) && field.item) {
      const { item } = field;
      if (value.length) blocks.push(value.map((entry) => listItem(item, entry, origin)).join("\n"));
    } else {
      const text = inline(field, value, origin);
      if (text) blocks.push(text);
    }
  }
  return blocks.join("\n\n");
}

/** Clean Markdown for a page. Pass sections that are already resolved. */
export function pageToMarkdown(page: { title: string; seo: Seo; sections: SectionInstance[] }, schemas: SectionSchema[], origin = ""): string {
  const sections = page.sections.map((section) => sectionToMarkdown(section, schemas.find((schema) => schema.type === section.type), 2, origin));
  return `${[`# ${page.seo.title || page.title}`, page.seo.description ? `> ${page.seo.description}` : "", ...sections].filter(Boolean).join("\n\n")}\n`;
}

export function postToMarkdown(post: { title: string; excerpt: string; body: string; author: string; publishedAt: string | null }): string {
  const byline = [post.author, post.publishedAt?.slice(0, 10)].filter(Boolean).join(", ");
  return `${[`# ${post.title}`, post.excerpt ? `> ${post.excerpt}` : "", byline, post.body.trim()].filter(Boolean).join("\n\n")}\n`;
}

export interface LlmsInput {
  name: string;
  tagline: string;
  origin: string;
  pages: { slug: string; title: string; description: string }[];
  posts: { slug: string; title: string; description: string }[];
}

/** /llms.txt: every entry links to a Markdown copy. */
export function llmsIndex(input: LlmsInput): string {
  const entry = (kind: string) => (item: LlmsInput["pages"][number]) =>
    `- [${item.title}](${input.origin}/api/public/${kind}/${item.slug}?format=markdown)${item.description ? `: ${item.description}` : ""}`;
  return `${[
    `# ${input.name}`,
    input.tagline ? `> ${input.tagline}` : "",
    input.pages.length ? `## Pages\n\n${input.pages.map(entry("pages")).join("\n")}` : "",
    input.posts.length ? `## Blog\n\n${input.posts.map(entry("blog")).join("\n")}` : "",
    `## Optional\n\n- [Everything in one file](${input.origin}/llms-full.txt)`,
  ].filter(Boolean).join("\n\n")}\n`;
}

export function llmsFull(input: Pick<LlmsInput, "name" | "tagline">, documents: string[]): string {
  return [`# ${input.name}\n\n> ${input.tagline}\n`, ...documents].join("\n---\n\n");
}
