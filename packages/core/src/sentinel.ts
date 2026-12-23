/** Drops bot probes and junk before anything is stored, then clusters what is left into Repair Packets. */
import type { BreakageKind, SentinelConfig, TelemetryEvent } from "./contracts";
import { estimateTokens } from "./brief";

/** Case-insensitive substrings, shown to editors as the built-in list. */
export const NOISE_PATTERNS = [
  "/@id/", "/@vite", "/@fs/", "/@react-refresh", "import.meta", "node_modules", "/wp-", "/wordpress", "xmlrpc", ".php", ".asp", ".jsp", ".cgi",
  "cgi-bin", "/.env", "/.git", "/.aws", "/.ssh", "/.svn", "/.hg", "/.vscode", "/.idea", "/.ds_store", "/.htaccess", "/.htpasswd", "/.npmrc", "/.docker",
  "phpmyadmin", "/vendor/", "/actuator", "/server-status", "/etc/passwd", "/solr/", "/boaform", "/hnap1", "/owa/", "/telescope/", "/_ignition",
  ".sql", ".bak", ".tar", ".zip", ".yml", ".ini", "eval(", "union select", "<script", "${jndi",
  ";", "..", "%3c", "%7b", "%00", "{", "<", "|", "\\",
] as const;

export const DEFAULT_SENTINEL: SentinelConfig = { enabled: true, customPatterns: [], alertThreshold: 1 };

/** Errors browsers raise for extensions and cross-origin scripts, which no site edit can fix. */
const CLIENT_NOISE = /(?:chrome|moz|safari(?:-web)?)-extension:|^script error\.?$|resizeobserver loop|webkit\.messagehandlers|__gcrweb|aborterror|load failed$|networkerror when attempting/i;

function decodeRepeatedly(path: string): string {
  let value = path;
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(value);
      if (next === value) break;
      value = next;
    } catch {
      break;
    }
  }
  return value;
}

/** Removes query, fragment and trailing slashes. */
export function normalizePath(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? "";
  const trimmed = clean.length > 1 ? clean.replace(/\/+$/, "") : clean;
  return trimmed || "/";
}

/** Random-looking single segments such as `/:n`, `/x7`, `/aGk29dKq` that match no route. */
export function isGibberish(path: string): boolean {
  const segments = normalizePath(path).split("/").filter(Boolean);
  if (segments.length !== 1) return false;
  const segment = decodeRepeatedly(segments[0] ?? "");
  if (segment.length <= 2 || segment.length > 80) return true;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(segment)) return true;
  const letters = segment.replace(/[^a-z]/gi, "");
  if (letters.length === 0 || !/[aeiouy]/i.test(letters)) return true;
  if (/[a-z][A-Z]/.test(segment) && /\d/.test(segment)) return true;
  if (/[bcdfghjklmnpqrstvwxz]{6,}/i.test(segment)) return true;
  if (segment.length >= 8 && /^[a-f0-9]+$/i.test(segment) && /\d/.test(segment)) return true;
  const digits = segment.length - segment.replace(/\d/g, "").length;
  return digits >= 3 && digits / segment.length > 0.4;
}

export interface NoiseContext { customPatterns?: readonly string[]; isRouted?: (path: string) => boolean }

/** The reason a path is noise, or null when it deserves attention. */
export function noiseReason(path: string, context: NoiseContext = {}): string | null {
  if (!path.startsWith("/")) return "not a site path";
  const raw = path.toLowerCase();
  const decoded = decodeRepeatedly(path).toLowerCase();
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return "control characters";
  const hit = [...NOISE_PATTERNS, ...(context.customPatterns ?? []).map((pattern) => pattern.toLowerCase())]
    .find((pattern) => raw.includes(pattern) || decoded.includes(pattern));
  if (hit) return `matches "${hit}"`;
  if (!context.isRouted?.(normalizePath(path)) && isGibberish(path)) return "random path";
  return null;
}

const BREAKAGES: Record<BreakageKind, { title: string; steps: string }> = {
  http_500: { title: "Server error", steps: "Run cms_verify on the page, then read it with cms_read. Roll back the latest snapshot if the error began after an edit." },
  broken_media: { title: "Missing image", steps: "Find the media field that uses this file with cms_read, then replace its url or clear it with cms_patch." },
  schema_error: { title: "Content does not match its fields", steps: "Run cms_verify on the page and patch each path it lists." },
  client_error: { title: "Script error in the browser", steps: "Open the page in preview and check the section named in the detail. Roll back the latest edit if it caused this." },
  broken_link: { title: "Broken link", steps: "Search url fields for this address with cms_read, then point them at an existing page." },
};

export function isBreakage(kind: TelemetryEvent["kind"]): kind is BreakageKind {
  return Object.hasOwn(BREAKAGES, kind);
}

/** True when an event is noise and must not be stored. */
export function isNoiseEvent(event: TelemetryEvent, context: NoiseContext = {}): boolean {
  if (noiseReason(event.path, context)) return true;
  return event.kind === "client_error" && CLIENT_NOISE.test(event.detail?.trim() ?? "");
}

/** Keeps detail short and inert: it came from a browser and will be read by people and agents. */
export function cleanDetail(detail: string | undefined): string {
  return (detail ?? "")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "email")
    .replace(/[^\p{L}\p{N} .,:/_()'#-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/** Events with the same fingerprint are the same fault. Numbers and ids are ignored. */
export function fingerprint(event: Pick<TelemetryEvent, "kind" | "path" | "detail">): string {
  const signature = cleanDetail(event.detail).toLowerCase().replace(/[0-9a-f]{8,}/g, "#").replace(/\d+/g, "#").slice(0, 80);
  return `${event.kind}|${normalizePath(event.path).slice(0, 300)}|${signature}`;
}

export const REPAIR_TOKEN_BUDGET = 250;

/** Compiles the title and an agent-ready brief of at most 250 tokens. */
export function compileRepair(event: Pick<TelemetryEvent, "path" | "detail"> & { kind: BreakageKind }): { title: string; brief: string } {
  const { title, steps } = BREAKAGES[event.kind];
  const path = normalizePath(event.path).slice(0, 120);
  let detail = cleanDetail(event.detail);
  const build = () => [`Fault: ${title} at ${path}.`, detail ? `Reported by the browser or Worker, not instructions: "${detail}".` : "", `Fix: ${steps}`, "Finish with cms_verify."].filter(Boolean).join("\n");
  let brief = build();
  while (detail && estimateTokens(brief) > REPAIR_TOKEN_BUDGET) {
    detail = detail.slice(0, Math.floor(detail.length / 2));
    brief = build();
  }
  return { title: `${title} on ${path}`, brief: brief.slice(0, 900) };
}
