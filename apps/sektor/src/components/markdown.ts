import { Marked } from "marked";

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

/**
 * Returns a URL that is safe to place in href or src, or "" when its scheme is not allowed.
 * Control characters and spaces are removed first because browsers ignore them when reading a scheme.
 */
export function safeUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  // eslint-disable-next-line no-control-regex
  const compact = trimmed.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029]/g, "");
  if (/^[a-z][a-z0-9+.-]*:/i.test(compact)) return /^(https?|mailto|tel):/i.test(compact) ? compact : "";
  return trimmed;
}

const markedByHeading = new Map<number, Marked>();

function instance(minHeading: number): Marked {
  const existing = markedByHeading.get(minHeading);
  if (existing) return existing;
  const created = new Marked({
    gfm: true,
    breaks: false,
    async: false,
    renderer: {
      html({ text }) {
        return escapeHtml(text);
      },
      heading({ tokens, depth }) {
        const level = Math.min(6, Math.max(minHeading, depth + minHeading - 2));
        return `<h${level}>${this.parser.parseInline(tokens)}</h${level}>\n`;
      },
      link({ href, title, tokens }) {
        const label = this.parser.parseInline(tokens);
        const url = safeUrl(href);
        if (!url) return label;
        const external = /^(https?:)?\/\//i.test(url) ? ' rel="noopener"' : "";
        return `<a href="${escapeHtml(url)}"${title ? ` title="${escapeHtml(title)}"` : ""}${external}>${label}</a>`;
      },
      image({ href, title, text }) {
        const url = safeUrl(href);
        if (!url) return escapeHtml(text);
        return `<img src="${escapeHtml(url)}" alt="${escapeHtml(text)}"${title ? ` title="${escapeHtml(title)}"` : ""} loading="lazy" decoding="async">`;
      },
    },
  });
  markedByHeading.set(minHeading, created);
  return created;
}

/** Markdown to HTML with raw HTML escaped. `minHeading` keeps the outline correct under the surrounding title. */
export function renderMarkdown(source: string, minHeading = 2): string {
  return instance(minHeading).parse(source, { async: false });
}
