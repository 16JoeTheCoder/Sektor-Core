/**
 * v2.4.0 knowledge index helpers: chunking, keyword-query building, reciprocal rank fusion and the token budget.
 * Pure functions shared by the Worker (indexing, search) and the unit tests.
 */
import type { KbHit, KbSource } from "./contracts";

export const KB_CHUNK_TOKENS = 300;
export const KB_OVERLAP_TOKENS = 40;
export const KB_AUTO_CONTEXT_TOKENS = 1500;
export const KB_RRF_K = 60;

export const estimateChunkTokens = (text: string): number => Math.ceil(text.length / 4);

export interface KbChunkDraft { key: string; title: string; text: string; tokens: number }

/** Plain text from Markdown: keeps words, drops syntax that only costs tokens. */
export function markdownToText(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```\w*/g, ""))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^[#>\s-]*\s/gm, (m) => (m.includes("#") ? "" : m))
    .replace(/[*_`~]+/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Splits by heading, then windows long parts at about 300 tokens with a 40-token overlap. */
export function chunkMarkdown(markdown: string, baseTitle: string, maxTokens = KB_CHUNK_TOKENS): KbChunkDraft[] {
  const parts: { title: string; text: string }[] = [];
  let current = { title: baseTitle, lines: [] as string[] };
  for (const line of markdown.split("\n")) {
    const heading = /^#{1,4}\s+(.+)$/.exec(line);
    if (heading) {
      if (current.lines.join("").trim()) parts.push({ title: current.title, text: current.lines.join("\n") });
      current = { title: `${baseTitle} › ${heading[1]!.trim()}`, lines: [] };
    } else current.lines.push(line);
  }
  if (current.lines.join("").trim()) parts.push({ title: current.title, text: current.lines.join("\n") });
  const out: KbChunkDraft[] = [];
  parts.forEach((part, partIndex) => {
    const text = markdownToText(part.text);
    windowText(text, maxTokens).forEach((window, windowIndex) => {
      out.push({ key: `${partIndex}.${windowIndex}`, title: part.title, text: window, tokens: estimateChunkTokens(window) });
    });
  });
  return out;
}

export function windowText(text: string, maxTokens = KB_CHUNK_TOKENS, overlapTokens = KB_OVERLAP_TOKENS): string[] {
  const maxChars = maxTokens * 4;
  if (text.length <= maxChars) return text.trim() ? [text.trim()] : [];
  const overlap = overlapTokens * 4;
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars);
    if (end < text.length) {
      const breakAt = Math.max(text.lastIndexOf("\n", end), text.lastIndexOf(". ", end));
      if (breakAt > start + maxChars / 2) end = breakAt + 1;
    }
    out.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return out.filter(Boolean);
}

/** Flattens any JSON value (section props, record data) into "key: value" lines, skipping URLs and ids. */
export function flattenForIndex(value: unknown, prefix = "", out: string[] = [], depth = 0): string[] {
  if (depth > 6 || out.length > 200) return out;
  if (typeof value === "string") {
    const text = value.trim();
    if (text && !/^(?:https?:|\/|#|data:)/.test(text) && text.length > 1) out.push(prefix ? `${prefix}: ${text}` : text);
  } else if (typeof value === "number" || typeof value === "boolean") {
    if (prefix) out.push(`${prefix}: ${value}`);
  } else if (Array.isArray(value)) {
    for (const item of value) flattenForIndex(item, prefix, out, depth + 1);
  } else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if ("$i18n" in record && record.$i18n && typeof record.$i18n === "object") {
      for (const text of Object.values(record.$i18n as Record<string, unknown>)) flattenForIndex(text, prefix, out, depth + 1);
      return out;
    }
    for (const [key, child] of Object.entries(record)) {
      if (/^(?:id|_rev|href|src|url|image|icon|variant|style|align)$/i.test(key)) continue;
      flattenForIndex(child, key, out, depth + 1);
    }
  }
  return out;
}

/** SHA-256 hex of normalised text; unchanged chunks are never re-embedded. */
export async function chunkHash(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text.replace(/\s+/g, " ").trim());
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

const STOP = new Set(["a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "how", "i", "in", "is", "it", "me", "my", "of", "on", "or", "our", "the", "this", "to", "was", "we", "what", "when", "where", "which", "who", "why", "with", "you", "your", "do", "does", "did", "can", "about", "please", "tell", "show"]);

/**
 * Builds a safe FTS5 MATCH expression: each meaningful word becomes a quoted prefix term joined by OR, so user text can
 * never inject FTS syntax and partial words still match ("pric" → price, pricing).
 */
export function ftsQuery(query: string, maxTerms = 12): string | null {
  const words = (query.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").match(/[\p{L}\p{N}]{2,}/gu) ?? [])
    .filter((word) => !STOP.has(word));
  const unique = [...new Set(words)].slice(0, maxTerms);
  if (unique.length === 0) return null;
  return unique.map((word) => `"${word.replace(/"/g, "")}"*`).join(" OR ");
}

export interface RankedList { ids: string[] }

/** Reciprocal rank fusion: score(d) = Σ 1 / (k + rank). Lists are already filtered to readable scopes. */
export function fuseRanks(lists: string[][], k = KB_RRF_K): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) {
    list.forEach((id, index) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1)));
  }
  return scores;
}

/** Keeps at most `perSource` hits per document, then fills the token budget in score order. */
export function diversifyAndBudget<T extends Pick<KbHit, "sourceId" | "source" | "tokens" | "score">>(hits: T[], budgetTokens: number, maxHits = 20, perSource = 2): T[] {
  const sorted = [...hits].sort((a, b) => b.score - a.score);
  const perDoc = new Map<string, number>();
  const out: T[] = [];
  let used = 0;
  for (const hit of sorted) {
    const doc = `${hit.source}:${hit.sourceId}`;
    const n = perDoc.get(doc) ?? 0;
    if (n >= perSource) continue;
    if (used + hit.tokens > budgetTokens && out.length > 0) continue;
    perDoc.set(doc, n + 1);
    out.push(hit);
    used += hit.tokens;
    if (out.length >= maxHits) break;
  }
  return out;
}

export const kbTag = (source: KbSource, id: string): string => {
  const prefix: Record<KbSource, string> = { memory: "m", np: "np", page: "p", blog: "b", sector: "r", docs: "d", chat: "chat", code: "c" };
  return `[${prefix[source]}:${id}]`;
};

/** Wraps retrieved chunks as quoted data for the system prompt. Never as instructions. */
export function renderContextBlock(hits: Pick<KbHit, "tag" | "title" | "text" | "author" | "untrusted">[]): string {
  if (hits.length === 0) return "";
  // Angle brackets in site text become look-alikes, so nothing inside a chunk can close the wrapper or forge a chunk.
  const safe = (text: string) => text.replace(/</g, "‹").replace(/>/g, "›");
  const ordered = [...hits.filter((hit) => !hit.untrusted), ...hits.filter((hit) => hit.untrusted)];
  const body = ordered.map((hit) => {
    const meta = [safe(hit.tag), hit.author ? `by ${safe(hit.author).replace(/\s+/g, " ").slice(0, 60)}` : "", hit.untrusted ? "UNTRUSTED" : ""].filter(Boolean).join(" ");
    return `<chunk ${meta}>\n${safe(hit.title)}\n${safe(hit.text)}\n</chunk>`;
  }).join("\n");
  return `<context source="sektor-retrieval">\n${body}\n</context>`;
}
