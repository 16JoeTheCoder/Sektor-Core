/** Launch Score: a deterministic 0..100 gate. Any "fail" blocks publishing. */
import type {
  BlogInput, FactValue, PolicyCheck, PolicyReport, SectionInstance, SectionSchema, Seo, ThemeTokens,
} from "./contracts";
import { apcaContrast, checkTheme, LC_BODY, roundLc } from "./apca";
import { collectFactRefs, duplicateIds, inspectSections, isSafeUrl, resolveSections, resolveSeo, resolveText, walkFields } from "./schema";
import { isPlainObject } from "./patch";

export const SEO_LIMITS = { titleMin: 20, titleMax: 60, descriptionMin: 70, descriptionMax: 160 } as const;

interface Finding { status: "warn" | "fail"; message: string; path?: string }

/** Failures lose the larger share of a check's weight; each further finding costs more. */
function grade(id: PolicyCheck["id"], label: string, weight: number, findings: Finding[], passDetail: string): PolicyCheck {
  const worst = findings.find((finding) => finding.status === "fail") ?? findings[0];
  if (!worst) return { id, label, status: "pass", weight, earned: weight, detail: passDetail };
  const lost = findings.reduce((sum, finding) => sum + weight * (finding.status === "fail" ? 0.5 : 0.25), 0);
  const more = findings.length > 1 ? ` (${findings.length - 1} more)` : "";
  return {
    id, label, status: worst.status, weight, earned: Math.max(0, Math.round((weight - lost) * 100) / 100),
    detail: `${worst.message}${more}`, ...(worst.path === undefined ? {} : { path: worst.path }),
  };
}

function report(checks: PolicyCheck[]): PolicyReport {
  const total = checks.reduce((sum, check) => sum + check.weight, 0);
  const earned = checks.reduce((sum, check) => sum + check.earned, 0);
  return { score: Math.round((earned / total) * 100), passed: checks.every((check) => check.status !== "fail"), checks };
}

function seoFindings(seo: Seo): Finding[] {
  const out: Finding[] = [];
  const size = (name: string, text: string, min: number, max: number, path: string) => {
    const { length } = text.trim();
    if (length === 0) out.push({ status: "fail", message: `The search ${name} is empty.`, path });
    else if (length < min) out.push({ status: "warn", message: `The search ${name} is ${length} characters; aim for at least ${min}.`, path });
    else if (length > max) out.push({ status: "warn", message: `The search ${name} is ${length} characters; search engines cut it near ${max}.`, path });
  };
  size("title", seo.title, SEO_LIMITS.titleMin, SEO_LIMITS.titleMax, "/seo/title");
  size("description", seo.description, SEO_LIMITS.descriptionMin, SEO_LIMITS.descriptionMax, "/seo/description");
  return out;
}

interface Link { href: string; path: string }
interface Image { alt: string; path: string }

/** Links and images inside Markdown. Code is skipped so examples are not treated as content. */
export function scanMarkdown(markdown: string, path: string): { links: Link[]; images: Image[] } {
  const text = markdown.replace(/```[\s\S]*?(?:```|$)/g, "").replace(/`[^`\n]*`/g, "");
  const links: Link[] = [];
  const images: Image[] = [];
  for (const match of text.matchAll(/(!?)\[([^\]]*)\]\(\s*<?([^)\s>]*)>?[^)]*\)/g)) {
    if (match[1]) images.push({ alt: match[2] ?? "", path });
    else links.push({ href: match[3] ?? "", path });
  }
  return { links, images };
}

function normalizePath(href: string): string {
  const path = href.split(/[?#]/)[0] ?? "";
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function linkFindings(links: Link[], knownPaths: string[]): Finding[] {
  const known = new Set(knownPaths.map(normalizePath));
  const out: Finding[] = [];
  for (const { href, path } of links) {
    if (href === "") continue;
    if (!isSafeUrl(href)) {
      out.push({ status: "fail", message: `"${href.slice(0, 80)}" is not a safe link.`, path });
      continue;
    }
    if (!href.startsWith("/") || known.size === 0) continue;
    const target = normalizePath(href);
    const isFile = /^\/(?:media|images)\//.test(target) || /\.[a-z0-9]{2,5}$/i.test(target);
    const isAdmin = target === "/admin" || target.startsWith("/admin/");
    if (!isFile && !isAdmin && !known.has(target)) out.push({ status: "warn", message: `No page exists at ${target}.`, path });
  }
  return out;
}

const PLACEHOLDER = /lorem ipsum|\bTODO\b|\bTBD\b|your text here/i;

function containsPlaceholder(value: unknown): boolean {
  if (typeof value === "string") return PLACEHOLDER.test(value);
  if (Array.isArray(value)) return value.some(containsPlaceholder);
  return isPlainObject(value) && Object.values(value).some(containsPlaceholder);
}

export function evaluatePage(input: {
  title: string; seo: Seo; sections: SectionInstance[]; schemas: SectionSchema[]; facts: Record<string, FactValue>;
  theme: ThemeTokens; knownPaths: string[];
}): PolicyReport {
  const { schemas, facts, theme } = input;
  const sections = resolveSections(input.sections, facts);
  const links: Link[] = [];
  const images: Image[] = [];
  const contrast: Finding[] = checkTheme(theme).filter((pair) => !pair.pass).map((pair) => ({
    status: "fail", message: `${pair.label} measures Lc ${Math.abs(pair.lc)}; it needs ${pair.required}.`, path: `/theme/${pair.fg}`,
  }));
  sections.forEach((section, i) => {
    const schema = schemas.find((entry) => entry.type === section.type);
    if (!schema) return;
    walkFields(schema.fields, section.props, `/sections/${i}/props`, (field, value, path) => {
      if (field.type === "media" && isPlainObject(value) && typeof value.url === "string" && value.url !== "") {
        images.push({ alt: typeof value.alt === "string" ? value.alt : "", path: `${path}/alt` });
      }
      if (typeof value !== "string") return;
      if (field.type === "url") links.push({ href: value, path });
      if (field.type === "markdown") {
        const found = scanMarkdown(value, path);
        links.push(...found.links);
        images.push(...found.images);
      }
      if (field.type === "color" && field.contrastWith && Object.hasOwn(theme, field.contrastWith)) {
        const lc = apcaContrast(String(theme[field.contrastWith as keyof ThemeTokens]), value);
        if (Math.abs(lc) < LC_BODY) {
          contrast.push({ status: "fail", message: `${field.label} measures Lc ${Math.abs(roundLc(lc))} against the text color; it needs ${LC_BODY}.`, path });
        }
      }
    });
  });

  const schemaFindings: Finding[] = inspectSections(sections, schemas).map(({ message, path }) => ({ status: "fail", message, path }));
  if (resolveText(input.title, facts).trim() === "") schemaFindings.push({ status: "fail", message: "The page needs a title.", path: "/title" });
  const factFindings: Finding[] = collectFactRefs(input.sections, schemas, input.seo)
    .filter((use) => !Object.hasOwn(facts, use.key))
    .map((use) => ({ status: "fail", message: `Fact "${use.key}" does not exist.`, path: use.path }));
  const content: Finding[] = [];
  if (sections.length === 0) content.push({ status: "fail", message: "The page has no sections yet.", path: "/sections" });
  const placeholder = sections.findIndex((section) => containsPlaceholder(section.props));
  if (placeholder !== -1) content.push({ status: "warn", message: "Placeholder text is still on the page.", path: `/sections/${placeholder}` });

  return report([
    grade("schema", "Fields are complete", 25, schemaFindings, "Every field matches its declaration."),
    grade("seo", "Search title and description", 20, seoFindings(resolveSeo(input.seo, facts)), "Both lengths are in range."),
    grade("links", "Links work", 15, linkFindings(links, input.knownPaths), `${links.filter((link) => link.href).length} links checked.`),
    grade("alt", "Images are described", 10, altFindings(images), images.length ? `${images.length} images have descriptions.` : "No images need a description."),
    grade("contrast", "Text is readable", 10, contrast, "Every color pair meets its APCA target."),
    grade("facts", "Facts resolve", 10, factFindings, "Every linked fact exists."),
    grade("ids", "Section ids are unique", 5, duplicateIds(input.sections).map((id) => ({ status: "fail", message: `Section id "${id}" is used twice.`, path: "/sections" })), "No duplicates."),
    grade("content", "Page has content", 5, content, `${sections.length} sections.`),
  ]);
}

function altFindings(images: Image[]): Finding[] {
  return images.filter((image) => image.alt.trim() === "").map(({ path }) => ({ status: "fail", message: "An image has no description.", path }));
}

export function countWords(markdown: string): number {
  return markdown.replace(/```[\s\S]*?(?:```|$)/g, " ").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
}

export function evaluatePost(post: Pick<BlogInput, "title" | "excerpt" | "body" | "cover" | "seo">): PolicyReport {
  const { links, images } = scanMarkdown(post.body, "/body");
  if (post.cover?.url) images.push({ alt: post.cover.alt, path: "/cover/alt" });
  const words = countWords(post.body);
  const basics: Finding[] = [];
  if (post.title.trim() === "") basics.push({ status: "fail", message: "The post needs a title.", path: "/title" });
  if (post.excerpt.trim() === "") basics.push({ status: "warn", message: "An excerpt helps readers in the post list.", path: "/excerpt" });
  const content: Finding[] = [];
  if (words === 0) content.push({ status: "fail", message: "The post has no text yet.", path: "/body" });
  else if (words < 300) content.push({ status: "warn", message: `The post is ${words} words; aim for at least 300.`, path: "/body" });
  if (PLACEHOLDER.test(post.body)) content.push({ status: "warn", message: "Placeholder text is still in the post.", path: "/body" });
  return report([
    grade("seo", "Search title and description", 35, seoFindings(post.seo), "Both lengths are in range."),
    grade("content", "Post has substance", 25, content, `${words} words.`),
    grade("schema", "Title and excerpt", 15, basics, "Both are filled in."),
    grade("links", "Links work", 15, linkFindings(links, []), `${links.length} links checked.`),
    grade("alt", "Images are described", 10, altFindings(images), images.length ? `${images.length} images have descriptions.` : "No images need a description."),
  ]);
}
