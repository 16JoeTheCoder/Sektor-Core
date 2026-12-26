/** Tier C full-repo helpers: path guard, core/site/config classification and a compact (< 600 token) repo map. */
import type { RepoPathClass, RepoTreeEntry } from "./contracts";
import { estimateTokens } from "./brief";

export interface CoreFilesManifest { corePaths: string[]; siteOwnedPaths: string[] }

const BLOCKED: { test: (path: string) => boolean; reason: string }[] = [
  { test: (p) => p.split("/").includes(".."), reason: "Parent-directory segments are not allowed." },
  { test: (p) => p.startsWith("/") || /^[a-zA-Z]:/.test(p), reason: "Use a path relative to the repository root." },
  { test: (p) => p === ".git" || p.startsWith(".git/") || p.includes("/.git/"), reason: "Git internals are off limits." },
  { test: (p) => /(?:^|\/)\.env(?:\.|$)/.test(p) || /(?:^|\/)\.dev\.vars/.test(p), reason: "Environment and secret files are never exposed." },
  { test: (p) => /\.(?:pem|key|p12|pfx|crt|jks)$/i.test(p) || /(?:^|\/)id_(?:rsa|ed25519)/.test(p), reason: "Keys and certificates are never exposed." },
  { test: (p) => /(?:^|\/)node_modules(?:\/|$)/.test(p), reason: "node_modules is not part of the source." },
  { test: (p) => /(?:^|\/)(?:dist|\.astro|\.wrangler|coverage)(?:\/|$)/.test(p), reason: "Build output is not part of the source." },
  { test: (p) => /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?)$/.test(p), reason: "Lockfiles change only through the package manager." },
];

/** Normalises and checks a repository path. Every repo read and write goes through this first. */
export function guardRepoPath(raw: string): { ok: true; path: string } | { ok: false; reason: string } {
  const path = raw.trim().replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^\.\//, "").replace(/\/$/, "");
  if (!path) return { ok: false, reason: "The path is empty." };
  if (path.length > 400 || /[\u0000-\u001f]/.test(path)) return { ok: false, reason: "The path is not valid." };
  for (const rule of BLOCKED) if (rule.test(path)) return { ok: false, reason: rule.reason };
  return { ok: true, path };
}

/** `dir/**` matches the folder and everything under it; anything else matches exactly. */
export function matchesRepoPattern(path: string, pattern: string): boolean {
  if (pattern.endsWith("/**")) {
    const base = pattern.slice(0, -3);
    return path === base || path.startsWith(`${base}/`);
  }
  return path === pattern;
}

const CONFIG_FILES = /^(?:package\.json|pnpm-workspace\.yaml|tsconfig(?:\.base)?\.json|sektor\.core-files\.json|release-manifest\.json|apps\/sektor\/wrangler\.jsonc|apps\/sektor\/astro\.config\.mjs|apps\/sektor\/package\.json|packages\/[^/]+\/package\.json|\.github\/.+|\.gitignore)$/;

/** `config` for build and deploy settings, `core` for upgrade-managed code, `site` for everything the site owns. */
export function classifyRepoPath(path: string, manifest: CoreFilesManifest): RepoPathClass {
  if (manifest.siteOwnedPaths.some((pattern) => matchesRepoPattern(path, pattern))) return "site";
  if (CONFIG_FILES.test(path)) return "config";
  if (manifest.corePaths.some((pattern) => matchesRepoPattern(path, pattern))) return "core";
  return "site";
}

/**
 * Folds a tree into a short map: one line per top-level area with file counts and the few files an agent most
 * often needs, trimmed until it fits `budget` tokens.
 */
export function compileRepoMap(entries: RepoTreeEntry[], budget = 560): { map: string; tokens: number } {
  const blobs = entries.filter((entry) => entry.type === "blob");
  const groups = new Map<string, { files: number; bytes: number; cls: Set<RepoPathClass>; sample: string[] }>();
  for (const entry of blobs) {
    const parts = entry.path.split("/");
    const key = parts.length > 3 ? parts.slice(0, 3).join("/") : parts.length > 1 ? parts.slice(0, -1).join("/") : ".";
    const group = groups.get(key) ?? { files: 0, bytes: 0, cls: new Set<RepoPathClass>(), sample: [] };
    group.files += 1;
    group.bytes += entry.size;
    group.cls.add(entry.class);
    if (group.sample.length < 3 && /\.(?:ts|tsx|astro|json|css|sql|md)$/.test(entry.path)) group.sample.push(parts.at(-1) ?? "");
    groups.set(key, group);
  }
  const rows = [...groups.entries()].sort((a, b) => b[1].files - a[1].files);
  const line = ([dir, g]: (typeof rows)[number], withSample: boolean) =>
    `${dir} [${[...g.cls].join("/")}] ${g.files}f ${Math.round(g.bytes / 1024)}KB${withSample && g.sample.length ? `: ${g.sample.join(", ")}` : ""}`;
  const head = `repo ${blobs.length} files; classes core=upgrade-managed site=yours config=build`;
  for (const withSample of [true, false]) {
    for (let take = rows.length; take > 0; take = Math.floor(take * 0.8)) {
      const body = rows.slice(0, take).map((row) => line(row, withSample));
      const more = rows.length > take ? [`+${rows.length - take} more dirs`] : [];
      const map = [head, ...body, ...more].join("\n");
      const tokens = estimateTokens(map);
      if (tokens <= budget) return { map, tokens };
    }
  }
  const map = head;
  return { map, tokens: estimateTokens(map) };
}

/** Lines `start..end` (1-based, inclusive) of a text file, clamped to the file and to 400 lines. */
export function sliceLines(content: string, start?: number, end?: number): { text: string; startLine: number; endLine: number; totalLines: number } {
  const lines = content.split("\n");
  const total = lines.length;
  const from = Math.min(Math.max(1, start ?? 1), total);
  const to = Math.min(total, Math.max(from, end ?? from + 399), from + 399);
  return { text: lines.slice(from - 1, to).join("\n"), startLine: from, endLine: to, totalLines: total };
}
