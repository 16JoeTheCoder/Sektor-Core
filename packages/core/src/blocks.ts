/** Tier A primitive prop validators and the Tier B block-tree sanitizer. No HTML, no scripts, no event attributes. */
import { z } from "zod";
import {
  BLOCK_LIMITS, BLOCK_NODE_TYPES, TIER_A_PRIMITIVES,
  type BlockNode, type TierAPrimitiveType, type ValidationIssue,
} from "./contracts";
import { apcaContrast } from "./apca";

/* Local copies of the link rules in schema.ts (kept here so the two modules do not import each other). */
const safeHref = (url: string) => !/[\u0000-\u0020\u007f\\]/.test(url) && /^(?:\/(?!\/)|#|\?|https?:\/\/[^/]|mailto:|tel:)/i.test(url);
const safeSrc = (url: string) => /^(?:\/(?!\/)|https:\/\/[^/])/i.test(url) && !/[\u0000-\u0020\u007f\\"'<>]/.test(url);
/** Any tag-looking text, entity-encoded script, or `javascript:` scheme is refused outright. */
const HTML_LIKE = /<\/?[a-z!?]|&lt;\s*\/?\s*script|javascript\s*:|data\s*:\s*text\/html|\bon[a-z]+\s*=/i;

export function looksLikeHtml(text: string): boolean {
  return HTML_LIKE.test(text);
}

const plainText = (max: number) => z.string().max(max).refine((value) => !looksLikeHtml(value), "Raw HTML, scripts and event handlers are not allowed.");
const href = z.string().max(2048).refine(safeHref, "Links must be site paths, https, mailto: or tel:.");
const src = z.string().max(2048).refine(safeSrc, "Images must load from this site or over https.");

const nodeShape = z.strictObject({
  type: z.enum(BLOCK_NODE_TYPES),
  text: plainText(BLOCK_LIMITS.maxText).optional(),
  value: plainText(40).optional(),
  level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  href: href.optional(),
  src: src.optional(),
  width: z.number().int().min(1).max(4096).optional(),
  height: z.number().int().min(1).max(4096).optional(),
  columns: z.number().int().min(1).max(6).optional(),
  gap: z.enum(["none", "sm", "md", "lg"]).optional(),
  align: z.enum(["start", "center", "end"]).optional(),
  tone: z.enum(["default", "muted", "accent", "inverse"]).optional(),
  size: z.enum(["sm", "md", "lg", "xl"]).optional(),
  children: z.array(z.unknown()).max(BLOCK_LIMITS.maxNodes).optional(),
});

const CONTAINERS = new Set<BlockNode["type"]>(["stack", "grid", "card"]);
const NEEDS_TEXT = new Set<BlockNode["type"]>(["heading", "text", "badge", "button"]);

export type BlockTreeCheck = { ok: true; tree: BlockNode; nodes: number; depth: number } | { ok: false; issues: ValidationIssue[] };

/**
 * Validates and normalizes a Tier B tree: strict allowlist of node types and keys, depth <= 6, nodes <= 80,
 * plain text only, safe links and images. Returns a fresh tree that contains nothing the input did not declare.
 */
export function sanitizeBlockTree(input: unknown): BlockTreeCheck {
  const issues: ValidationIssue[] = [];
  let nodes = 0;
  let maxDepth = 0;
  const walk = (raw: unknown, path: string, depth: number): BlockNode | null => {
    nodes += 1;
    maxDepth = Math.max(maxDepth, depth);
    if (depth > BLOCK_LIMITS.maxDepth) {
      issues.push({ path, message: `Trees can be at most ${BLOCK_LIMITS.maxDepth} levels deep.` });
      return null;
    }
    if (nodes > BLOCK_LIMITS.maxNodes) {
      if (nodes === BLOCK_LIMITS.maxNodes + 1) issues.push({ path, message: `Trees can hold at most ${BLOCK_LIMITS.maxNodes} nodes.` });
      return null;
    }
    const parsed = nodeShape.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) issues.push({ path: `${path}${issue.path.length ? `/${issue.path.join("/")}` : ""}`, message: issue.message });
      return null;
    }
    const { children, ...rest } = parsed.data;
    const node: BlockNode = { ...rest };
    if (NEEDS_TEXT.has(node.type) && !node.text?.trim()) issues.push({ path, message: `A ${node.type} node needs text.` });
    if (node.type === "image" && !node.src) issues.push({ path, message: "An image node needs src." });
    if (node.type === "image" && node.text === undefined) issues.push({ path, message: "An image node needs alt text in text (empty for decoration)." });
    if (node.type === "metric" && !node.value) issues.push({ path, message: "A metric node needs a value." });
    if (children?.length) {
      if (!CONTAINERS.has(node.type)) issues.push({ path: `${path}/children`, message: `Only stack, grid and card nodes can have children.` });
      else node.children = children.map((child, index) => walk(child, `${path}/children/${index}`, depth + 1)).filter((child): child is BlockNode => child !== null);
    }
    return node;
  };
  const tree = walk(input, "", 1);
  if (!tree || issues.length) return { ok: false, issues: issues.length ? issues : [{ path: "", message: "The block tree is empty." }] };
  return { ok: true, tree, nodes, depth: maxDepth };
}

/* ---------------------------- Tier A primitives ---------------------------- */

const text = (max: number) => plainText(max).optional();
const link = z.strictObject({ label: plainText(40).optional(), href: href.or(z.literal("")).optional() }).optional();
const media = z.object({ url: z.string().max(2048).refine((url) => url === "" || safeSrc(url), "Unsafe image URL."), alt: plainText(300) }).loose().optional();
const stat = z.object({ value: plainText(32), unit: text(12), label: plainText(80) }).loose();
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/).optional();

/** Light structural validators for the 12 primitives. Field-level rules still come from sektor.schema.json. */
export const tierAPropsSchemas: Record<TierAPrimitiveType, z.ZodType> = {
  "hero-monolith": z.object({ eyebrow: text(60), headline: plainText(60), headlineSecond: text(60), subtitle: text(200), metrics: z.array(stat).max(4).optional(), trigger: link, beamColor: color }).loose(),
  "brutalist-grid": z.object({
    rows: z.array(z.object({ cells: z.array(z.object({ word: text(16), label: text(32), span: z.number().int().min(1).max(6).optional(), tone: z.enum(["bone", "accent", "void"]).optional() }).loose()).min(1).max(6) }).loose()).min(1).max(4),
    schematic: z.enum(["architecture", "none"]).optional(), copy: z.array(plainText(280)).max(4).optional(), cta: link,
  }).loose(),
  "bento-grid": z.object({ eyebrow: text(60), title: plainText(90), intro: text(280), cards: z.array(z.object({ kicker: text(32), title: plainText(60), body: text(240), size: z.string().optional(), visual: z.string().optional() }).loose()).min(1).max(8) }).loose(),
  "split-media": z.object({ title: plainText(90), body: z.string().max(4000).optional(), image: media, reverse: z.boolean().optional(), cta: link }).loose(),
  "stat-bar": z.object({ title: text(90), stats: z.array(stat).min(1).max(6), tone: z.enum(["dark", "bone", "accent"]).optional() }).loose(),
  "comparison-table": z.object({ title: plainText(90), intro: text(280), columns: z.array(plainText(40)).min(1).max(6), rows: z.array(z.object({ label: plainText(60), values: z.array(plainText(60)).max(6).optional(), highlight: z.boolean().optional() }).loose()).min(1).max(20) }).loose(),
  "pricing-cards": z.object({ title: plainText(90), intro: text(280), plans: z.array(z.object({ name: plainText(40), price: plainText(16) }).loose()).min(1).max(4), footnote: text(300) }).loose(),
  "faq-accordion": z.object({ title: plainText(90), items: z.array(z.object({ question: plainText(160), answer: plainText(1200) }).loose()).min(1).max(20) }).loose(),
  "testimonial-strip": z.object({ title: text(90), quotes: z.array(z.object({ quote: plainText(400), name: plainText(80), role: text(80), avatar: media }).loose()).min(1).max(6) }).loose(),
  "gallery-grid": z.object({ title: text(90), columns: z.number().int().min(2).max(4).optional(), images: z.array(media).min(1).max(24) }).loose(),
  "cta-banner": z.object({ eyebrow: text(60), headline: plainText(90), body: text(240), primaryCta: link, secondaryCta: link, background: color, variant: z.enum(["band", "launch"]).optional() }).loose(),
  "rich-markdown": z.object({ title: text(90), body: z.string().max(20000), width: z.enum(["narrow", "wide"]).optional() }).loose(),
};

export function isTierAPrimitive(type: string): type is TierAPrimitiveType {
  return (TIER_A_PRIMITIVES as readonly string[]).includes(type);
}

/** Validates already-resolved props of a primitive (strings, not localized maps). */
export function validateTierAProps(type: TierAPrimitiveType, props: unknown): ValidationIssue[] {
  const parsed = tierAPropsSchemas[type].safeParse(props);
  return parsed.success ? [] : parsed.error.issues.map((issue) => ({ path: issue.path.length ? `/${issue.path.join("/")}` : "", message: issue.message }));
}

/** Contrast between a primitive's background colour and the light ink it renders on top. */
export function primitiveContrast(background: string, ink = "#F3F1EC"): { lc: number; pass: boolean } {
  const lc = Math.abs(apcaContrast(ink, background));
  return { lc: Math.round(lc * 10) / 10, pass: lc >= 60 };
}
