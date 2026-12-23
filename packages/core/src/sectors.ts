/** Stackable Sectors manifest validation, canonical SHA-256 verification, semver compat, and Tier 2 helper. */
import {
  sectorManifestSchema,
  type CodeSectorServerDef, type SectorManifest, type ValidationIssue,
} from "./contracts";
import { zodIssues } from "./schema";
import { compareSemver, parseSemver } from "./versions";

export type SectorManifestValidation =
  | { ok: true; manifest: SectorManifest }
  | { ok: false; issues: ValidationIssue[] };

export function validateSectorManifest(input: unknown): SectorManifestValidation {
  const parsed = sectorManifestSchema.safeParse(input);
  if (!parsed.success) return { ok: false, issues: zodIssues(parsed.error) };
  return { ok: true, manifest: parsed.data };
}

function sortKeysDeep(value: unknown, omitSha256: boolean): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortKeysDeep(item, false));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (omitSha256 && key === "sha256") continue;
      const entry = record[key];
      if (entry !== undefined) sorted[key] = sortKeysDeep(entry, false);
    }
    return sorted;
  }
  return value;
}

/** Deeply sorts all object keys alphabetically while omitting top-level `sha256`, serialized as compact JSON. */
export function canonicalSectorPayload(manifest: Record<string, unknown> | SectorManifest): string {
  return JSON.stringify(sortKeysDeep(manifest, true));
}

async function sha256HexString(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";
  for (const byte of digest) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

/** Computes lowercase Web Crypto SHA-256 over `canonicalSectorPayload(manifest)` and compares against `manifest.sha256`. */
export async function verifySectorSha256(manifest: SectorManifest): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/i.test(manifest.sha256)) return false;
  const computed = await sha256HexString(canonicalSectorPayload(manifest));
  return computed === manifest.sha256.toLowerCase();
}

function matchesComparator(appVersion: string, token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed || trimmed === "*") return true;
  const parsedApp = parseSemver(appVersion);
  if (!parsedApp) return false;

  if (trimmed.startsWith("^")) {
    const baseStr = trimmed.slice(1).trim();
    const base = parseSemver(baseStr);
    if (!base) return false;
    if (compareSemver(appVersion, baseStr) < 0) return false;
    let upper: string;
    if (base.major > 0) upper = `${base.major + 1}.0.0`;
    else if (base.minor > 0) upper = `0.${base.minor + 1}.0`;
    else upper = `0.0.${base.patch + 1}`;
    return compareSemver(appVersion, upper) < 0;
  }

  if (trimmed.startsWith("~")) {
    const baseStr = trimmed.slice(1).trim();
    const base = parseSemver(baseStr);
    if (!base) return false;
    if (compareSemver(appVersion, baseStr) < 0) return false;
    return compareSemver(appVersion, `${base.major}.${base.minor + 1}.0`) < 0;
  }

  if (trimmed.startsWith(">=")) return compareSemver(appVersion, trimmed.slice(2).trim()) >= 0;
  if (trimmed.startsWith("<=")) return compareSemver(appVersion, trimmed.slice(2).trim()) <= 0;
  if (trimmed.startsWith(">")) return compareSemver(appVersion, trimmed.slice(1).trim()) > 0;
  if (trimmed.startsWith("<")) return compareSemver(appVersion, trimmed.slice(1).trim()) < 0;
  if (trimmed.startsWith("=")) return compareSemver(appVersion, trimmed.slice(1).trim()) === 0;

  if (!parseSemver(trimmed)) return false;
  return compareSemver(appVersion, trimmed) === 0;
}

/** Supports `*`, exact `x.y.z`, `^x.y.z`, `~x.y.z`, `>=x.y.z`, and space-separated ranges like `>=2.1.0 <3.0.0`. */
export function isSectorCompatible(appVersion: string, range: string): boolean {
  const cleaned = range.trim();
  if (!cleaned || cleaned === "*") return true;
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return true;
  return parts.every((part) => matchesComparator(appVersion, part));
}

/** Type-safe builder for Tier 2 Code Sector server definitions. */
export function defineCodeSectorServer<TApp, THelpers>(
  def: CodeSectorServerDef<TApp, THelpers>,
): CodeSectorServerDef<TApp, THelpers> {
  return def;
}

export type WebhookValidationResult = { ok: true } | { ok: false; reason: string };

function parseIpv4Parts(host: string): [number, number, number, number] | null {
  // Reject integer / hex / octal shorthand IP encodings (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) return [127, 0, 0, 1];
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) {
      if (/^0[0-7]+$/.test(part) || /^0x[0-9a-f]+$/i.test(part)) return [127, 0, 0, 1];
      return null;
    }
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums as [number, number, number, number];
}

function isPrivateOrReservedIpv4([a, b]: [number, number, number, number]): boolean {
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0) return true; // 192.0.0.0/24 & 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata", "metadata.google.internal", "ip6-localhost", "ip6-loopback"]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".localdomain"];

/**
 * Enforces HTTPS-only and blocks localhost, loopback, private IPv4/IPv6, link-local,
 * cloud metadata, and internal hostnames to prevent SSRF.
 */
export function validateWebhookUrl(rawUrl: string): WebhookValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: false, reason: "Webhook URL cannot be empty." };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: "Webhook URL is not a valid URL." };
  }
  if (url.protocol !== "https:") {
    return { ok: false, reason: "Webhook URL must use HTTPS." };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "Webhook URL must not contain embedded credentials." };
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return { ok: false, reason: "Webhook URL must have a hostname." };
  if (BLOCKED_HOSTNAMES.has(host) || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return { ok: false, reason: `Webhook host "${host}" is blocked by SSRF policy.` };
  }
  // Block bare IPv6 literals (loopback ::1, ULA fc00::/7, link-local fe80::/10, IPv4-mapped ::ffff:, etc.)
  if (host.includes(":")) {
    if (
      host === "::1" || host === "::" || host === "0:0:0:0:0:0:0:1"
      || host.startsWith("fc") || host.startsWith("fd")
      || host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb")
      || host.includes("ffff:")
    ) {
      return { ok: false, reason: `Webhook IPv6 address "${host}" is in a private or loopback range.` };
    }
    return { ok: false, reason: "Webhook URL must use a public HTTPS domain name, not a raw IPv6 address." };
  }
  const ipv4 = parseIpv4Parts(host);
  if (ipv4) {
    if (isPrivateOrReservedIpv4(ipv4)) {
      return { ok: false, reason: `Webhook IP address "${host}" is in a private, loopback, or reserved range.` };
    }
    return { ok: false, reason: "Webhook URL must use a public HTTPS domain name, not a bare IP address." };
  }
  if (!host.includes(".")) {
    return { ok: false, reason: `Webhook host "${host}" must be a fully qualified public domain.` };
  }
  return { ok: true };
}
