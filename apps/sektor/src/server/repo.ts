/**
 * Tier C full-repo API through the GitHub Data API. Secrets, lockfiles and build output are never readable; core
 * paths and direct commits to the default branch stay locked until an owner opens them. SEKTOR_MOCK_GITHUB=1 swaps
 * GitHub for a bundled fixture so tests never touch the network.
 */
import type { Hono } from "hono";
import {
  APP_VERSION, classifyRepoPath, compileRepoMap, guardRepoPath, repoCommitRequestSchema, repoConfigInputSchema, sliceLines,
  type CoreFilesManifest, type RepoCommitResult, type RepoConfigStatus, type RepoPathClass, type RepoTreeEntry, type RepoTreeResponse, type TokenScope,
} from "@sektor/core";
import coreFiles from "../../../../sektor.core-files.json";
import bundledSchema from "../../sektor.schema.json";
import { writeAudit } from "./audit";
import { authenticate } from "./auth";
import { now } from "./db";
import { ApiException, readBody, reply, type AppContext, type AppEnv, type Principal } from "./http";
import { safeFetch } from "./net";
import { decryptSecret, envFlag } from "./secrets";

export const CORE_MANIFEST: CoreFilesManifest = { corePaths: coreFiles.corePaths, siteOwnedPaths: coreFiles.siteOwnedPaths };
const TREE_TTL = 300;
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

interface ConfigRow { github_repo: string | null; github_token_enc: string | null; allow_direct_main_commit: number | null; allow_core_path_edits: number | null; default_branch: string | null }

export async function repoConfig(env: Env): Promise<RepoConfigStatus & { token: string }> {
  const row = await env.DB.prepare("SELECT github_repo, github_token_enc, allow_direct_main_commit, allow_core_path_edits, default_branch FROM sektor_updater_config WHERE id = 'default'").first<ConfigRow>();
  const token = row?.github_token_enc ? await decryptSecret(env, row.github_token_enc).catch(() => "") : "";
  const mock = envFlag(env, "SEKTOR_MOCK_GITHUB");
  return {
    allowDirectMainCommit: row?.allow_direct_main_commit === 1,
    allowCorePathEdits: row?.allow_core_path_edits === 1,
    defaultBranch: row?.default_branch || "main",
    githubRepo: row?.github_repo ?? "",
    githubConfigured: mock || Boolean(row?.github_repo && token),
    mock,
    token,
  };
}
const publicConfig = ({ token: _token, ...rest }: Awaited<ReturnType<typeof repoConfig>>): RepoConfigStatus => rest;

export const classify = (path: string): RepoPathClass => classifyRepoPath(path, CORE_MANIFEST);

/* ---------------------------- fixture ---------------------------- */

const FIXTURE_PATHS: [string, number][] = [
  ["README.md", 3900], ["package.json", 820], ["pnpm-lock.yaml", 178_000], ["sektor.core-files.json", 1100], ["release-manifest.json", 2900], [".env", 64],
  ["apps/sektor/sektor.schema.json", 41_000], ["apps/sektor/sektor.seed.json", 4200], ["apps/sektor/wrangler.jsonc", 820], ["apps/sektor/src/worker.ts", 1900],
  ["apps/sektor/src/pages/index.astro", 900], ["apps/sektor/src/styles/site.css", 51_000], ["apps/sektor/src/components/sections/Hero.astro", 7400],
  ["apps/sektor/src/server/app.ts", 5200], ["apps/sektor/src/server/mcp.ts", 17_000], ["apps/sektor/src/admin/AdminApp.tsx", 3000],
  ["packages/core/src/contracts.ts", 70_000], ["packages/core/src/operator.ts", 14_000], ["registry/sectors.json", 70_000],
];
function fixtureContent(path: string): string {
  if (path === "apps/sektor/sektor.schema.json") return `${JSON.stringify(bundledSchema, null, 2)}\n`;
  if (path === "sektor.core-files.json") return `${JSON.stringify(coreFiles, null, 2)}\n`;
  return `// ${path} (Sektor ${APP_VERSION} fixture)\nexport const fixture = true;\n`;
}

/* ---------------------------- GitHub ---------------------------- */

async function github<T>(cfg: { githubRepo: string; token: string }, path: string, init: RequestInit = {}): Promise<T> {
  if (!GITHUB_REPO_RE.test(cfg.githubRepo) || !cfg.token) throw new ApiException("BAD_REQUEST", "Connect GitHub in Settings → Versions & GitHub (repository and token) first.");
  const response = await safeFetch(`https://api.github.com/repos/${cfg.githubRepo}${path}`, {
    ...init,
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${cfg.token}`, "User-Agent": `Sektor/${APP_VERSION}`, "X-GitHub-Api-Version": "2022-11-28", ...(init.body ? { "Content-Type": "application/json" } : {}) },
  }, 10_000, "GitHub URL");
  if (!response.ok) {
    const detail = ((await response.json().catch(() => ({}))) as { message?: string }).message ?? "";
    throw new ApiException(response.status === 404 ? "NOT_FOUND" : response.status === 409 || response.status === 422 ? "CONFLICT" : "BAD_REQUEST", `GitHub answered ${response.status}${detail ? `: ${detail}` : ""}.`);
  }
  return (await response.json()) as T;
}

export async function loadRepoTree(env: Env, prefix = ""): Promise<RepoTreeResponse> {
  const cfg = await repoConfig(env);
  const ref = cfg.defaultBranch;
  const cacheKey = `sektor:repo-tree:${cfg.mock ? "mock" : cfg.githubRepo}:${ref}`;
  let entries: RepoTreeEntry[] | null = null;
  let truncated = false;
  let cached = false;
  const hit = await env.KV.get(cacheKey).catch(() => null);
  if (hit) {
    try {
      const parsed = JSON.parse(hit) as { entries: RepoTreeEntry[]; truncated: boolean };
      entries = parsed.entries;
      truncated = parsed.truncated;
      cached = true;
    } catch { entries = null; }
  }
  if (!entries) {
    const raw: { path: string; type: string; size?: number }[] = cfg.mock
      ? FIXTURE_PATHS.map(([path, size]) => ({ path, type: "blob", size }))
      : await github<{ tree: { path: string; type: string; size?: number }[]; truncated: boolean }>(cfg, `/git/trees/${encodeURIComponent(ref)}?recursive=1`).then((tree) => {
        truncated = tree.truncated;
        return tree.tree;
      });
    entries = raw.flatMap((entry) => {
      const checked = guardRepoPath(entry.path);
      if (!checked.ok || (entry.type !== "blob" && entry.type !== "tree")) return [];
      return [{ path: checked.path, type: entry.type as "blob" | "tree", size: entry.size ?? 0, class: classify(checked.path) }];
    }).slice(0, 8000);
    await env.KV.put(cacheKey, JSON.stringify({ entries, truncated }), { expirationTtl: TREE_TTL }).catch(() => {});
  }
  const scoped = prefix ? entries.filter((entry) => entry.path === prefix || entry.path.startsWith(`${prefix.replace(/\/$/, "")}/`)) : entries;
  const { map, tokens } = compileRepoMap(scoped);
  return { ref, entries: scoped, compactMap: map, mapTokens: tokens, truncated, cached };
}

export async function readRepoFile(env: Env, rawPath: string, start?: number, end?: number) {
  const checked = guardRepoPath(rawPath);
  if (!checked.ok) throw new ApiException("FORBIDDEN", checked.reason);
  const cfg = await repoConfig(env);
  let content: string;
  let sha: string;
  if (cfg.mock) {
    if (!FIXTURE_PATHS.some(([path]) => path === checked.path)) throw new ApiException("NOT_FOUND", `${checked.path} is not in the repository.`);
    content = fixtureContent(checked.path);
    sha = "0".repeat(40);
  } else {
    const file = await github<{ content?: string; encoding?: string; sha: string; type: string; size: number }>(cfg, `/contents/${checked.path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(cfg.defaultBranch)}`);
    if (file.type !== "file" || file.encoding !== "base64" || file.content === undefined) throw new ApiException("BAD_REQUEST", `${checked.path} is not a text file under 1 MB.`);
    const bytes = Uint8Array.from(atob(file.content.replace(/\s/g, "")), (ch) => ch.charCodeAt(0));
    content = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    sha = file.sha;
  }
  const slice = sliceLines(content, start, end);
  return { path: checked.path, ref: cfg.defaultBranch, class: classify(checked.path), content: slice.text, startLine: slice.startLine, endLine: slice.endLine, totalLines: slice.totalLines, sha };
}

export interface RepoSearchMatch { path: string; line: number; text: string }

/**
 * Text search for the agent. GitHub code search finds the files (1 subrequest, default branch), then up to six of
 * them are read to return exact line numbers; mock mode greps the fixture. Secrets and non-text paths are refused.
 */
export async function searchRepo(env: Env, query: string, prefix = "", maxMatches = 40): Promise<{ query: string; matches: RepoSearchMatch[]; filesSearched: number; truncated: boolean }> {
  const needle = query.trim();
  if (needle.length < 2 || needle.length > 120) throw new ApiException("BAD_REQUEST", "Search for 2 to 120 characters.");
  const scope = prefix ? guardRepoPath(prefix) : null;
  if (scope && !scope.ok) throw new ApiException("FORBIDDEN", scope.reason);
  const under = (path: string) => !scope || path === scope.path || path.startsWith(`${scope.path}/`);
  const cap = Math.max(1, Math.min(200, maxMatches));
  const cfg = await repoConfig(env);
  let files: { path: string; content: string }[];
  if (cfg.mock) {
    files = FIXTURE_PATHS.filter(([path]) => under(path) && guardRepoPath(path).ok && !/\.(?:png|jpe?g|webp|ico|woff2?)$/.test(path)).map(([path]) => ({ path, content: fixtureContent(path) }));
  } else {
    if (!GITHUB_REPO_RE.test(cfg.githubRepo) || !cfg.token) throw new ApiException("BAD_REQUEST", "Connect GitHub in Settings → Versions & GitHub (repository and token) first.");
    const q = `${JSON.stringify(needle)} repo:${cfg.githubRepo}${scope ? ` path:${scope.path}` : ""}`;
    const res = await safeFetch(`https://api.github.com/search/code?per_page=20&q=${encodeURIComponent(q)}`, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${cfg.token}`, "User-Agent": `Sektor/${APP_VERSION}`, "X-GitHub-Api-Version": "2022-11-28" },
    }, 10_000, "GitHub URL");
    if (!res.ok) throw new ApiException("BAD_REQUEST", `GitHub search answered ${res.status}.`);
    const found = ((await res.json()) as { items?: { path: string }[] }).items ?? [];
    const paths = found.map((item) => item.path).filter((path) => guardRepoPath(path).ok && under(path)).slice(0, 6);
    files = await Promise.all(paths.map(async (path) => ({ path, content: (await readRepoFile(env, path, 1, 100_000).catch(() => null))?.content ?? "" })));
  }
  const lower = needle.toLowerCase();
  const matches: RepoSearchMatch[] = [];
  let truncated = false;
  for (const file of files) {
    const lines = file.content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]!.toLowerCase().includes(lower)) continue;
      if (matches.length >= cap) { truncated = true; break; }
      matches.push({ path: file.path, line: i + 1, text: lines[i]!.trim().slice(0, 200) });
    }
    if (truncated) break;
  }
  return { query: needle, matches, filesSearched: files.length, truncated };
}

export async function commitRepo(env: Env, input: ReturnType<typeof repoCommitRequestSchema.parse>, author: string): Promise<RepoCommitResult> {
  const cfg = await repoConfig(env);
  const files = input.files.map((file) => {
    const checked = guardRepoPath(file.path);
    if (!checked.ok) throw new ApiException("FORBIDDEN", `${file.path}: ${checked.reason}`);
    return { path: checked.path, class: classify(checked.path), content: file.content, action: file.content === null ? ("delete" as const) : ("write" as const) };
  });
  if (input.target === "direct_main" && !cfg.allowDirectMainCommit) throw new ApiException("FORBIDDEN", "Direct commits to the default branch are turned off. An owner can allow them in Settings → Versions & GitHub.");
  const core = files.filter((file) => file.class === "core");
  if (core.length && !cfg.allowCorePathEdits) throw new ApiException("FORBIDDEN", `Core paths are upgrade-managed and locked: ${core.map((file) => file.path).slice(0, 5).join(", ")}.`);
  const branch = input.target === "direct_main" ? cfg.defaultBranch : (input.branch ?? `sektor/agent-${now().replace(/[^0-9]/g, "").slice(0, 14)}`);
  if (input.target === "branch" && branch === cfg.defaultBranch) throw new ApiException("BAD_REQUEST", "Pick a branch other than the default branch, or use direct_main.");
  const summary = files.map(({ path, class: cls, action }) => ({ path, class: cls, action }));
  if (input.dryRun) return { dryRun: true, target: input.target, branch, commitSha: null, prUrl: null, files: summary };
  if (cfg.mock) {
    const commitSha = Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return { dryRun: false, target: input.target, branch, commitSha, prUrl: null, files: summary };
  }
  const head = await github<{ object: { sha: string } }>(cfg, `/git/ref/heads/${encodeURIComponent(cfg.defaultBranch)}`);
  const parent = await github<{ tree: { sha: string } }>(cfg, `/git/commits/${head.object.sha}`);
  const tree = await github<{ sha: string }>(cfg, "/git/trees", {
    method: "POST",
    body: JSON.stringify({ base_tree: parent.tree.sha, tree: files.map((file) => (file.content === null ? { path: file.path, mode: "100644", type: "blob", sha: null } : { path: file.path, mode: "100644", type: "blob", content: file.content })) }),
  });
  const commit = await github<{ sha: string }>(cfg, "/git/commits", { method: "POST", body: JSON.stringify({ message: `${input.message}\n\nCommitted by ${author} through the Sektor repo API.`, tree: tree.sha, parents: [head.object.sha] }) });
  let prUrl: string | null = null;
  if (input.target === "direct_main") {
    await github(cfg, `/git/refs/heads/${encodeURIComponent(cfg.defaultBranch)}`, { method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }) });
  } else {
    await github(cfg, "/git/refs", { method: "POST", body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }) });
    const pr = await github<{ html_url: string }>(cfg, "/pulls", { method: "POST", body: JSON.stringify({ title: input.message, head: branch, base: cfg.defaultBranch, body: `Opened by ${author} through the Sektor repo API.` }) });
    prUrl = pr.html_url;
  }
  await env.KV.delete(`sektor:repo-tree:${cfg.githubRepo}:${cfg.defaultBranch}`).catch(() => {});
  return { dryRun: false, target: input.target, branch, commitSha: commit.sha, prUrl, files: summary };
}

/** Bearer tokens need the repo scope; sessions need an owner or editor. */
export function assertRepoAccess(principal: Principal, scope: TokenScope): void {
  if (principal.kind === "token" && !principal.scopes.includes(scope)) throw new ApiException("FORBIDDEN", `This token needs the ${scope} scope.`);
  if (principal.role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot use the repo API.");
}

async function repoPrincipal(c: AppContext, scope: TokenScope): Promise<Principal> {
  const principal = await authenticate(c, scope);
  assertRepoAccess(principal, scope);
  c.set("principal", principal);
  return principal;
}

/** Tree, file and commit take repo:* tokens, so they register before the admin:write guard. */
export function registerRepo(app: Hono<AppEnv>): void {
  app.get("/api/repo/tree", async (c) => {
    await repoPrincipal(c, "repo:read");
    return reply(c, "GET /api/repo/tree", await loadRepoTree(c.env, c.req.query("path") ?? ""));
  });
  app.get("/api/repo/file", async (c) => {
    await repoPrincipal(c, "repo:read");
    const num = (value: string | undefined) => (value && /^\d+$/.test(value) ? Number(value) : undefined);
    return reply(c, "GET /api/repo/file", await readRepoFile(c.env, c.req.query("path") ?? "", num(c.req.query("start")), num(c.req.query("end"))));
  });
  app.post("/api/repo/commit", async (c) => {
    const principal = await repoPrincipal(c, "repo:write");
    const body = await readBody(c, repoCommitRequestSchema, 4 * 1024 * 1024);
    let status = 200;
    try {
      return reply(c, "POST /api/repo/commit", await commitRepo(c.env, body, principal.label), body.dryRun ? 200 : 201);
    } catch (error) {
      status = error instanceof ApiException ? error.status : 500;
      throw error;
    } finally {
      await writeAudit(c.env, principal, { action: body.dryRun ? "repo.commit.dry_run" : "repo.commit", target: `repo:${body.target}`, keys: { files: body.files.map((file) => file.path) } }, status).catch(() => {});
    }
  });
}

/** Config sits behind the normal admin guard; changes are owner-only. */
export function registerRepoConfig(app: Hono<AppEnv>): void {
  app.get("/api/repo/config", async (c) => reply(c, "GET /api/repo/config", publicConfig(await repoConfig(c.env))));
  app.put("/api/repo/config", async (c) => {
    const principal = c.get("principal");
    if (principal.kind === "user" && principal.role !== "owner") throw new ApiException("FORBIDDEN", "Only an owner can change repository permissions.");
    const body = await readBody(c, repoConfigInputSchema, 4096);
    const current = await repoConfig(c.env);
    await c.env.DB.prepare(`INSERT INTO sektor_updater_config (id, allow_direct_main_commit, allow_core_path_edits, default_branch, updated_at) VALUES ('default', ?1, ?2, ?3, ?4)
      ON CONFLICT (id) DO UPDATE SET allow_direct_main_commit = excluded.allow_direct_main_commit, allow_core_path_edits = excluded.allow_core_path_edits, default_branch = excluded.default_branch, updated_at = excluded.updated_at`)
      .bind((body.allowDirectMainCommit ?? current.allowDirectMainCommit) ? 1 : 0, (body.allowCorePathEdits ?? current.allowCorePathEdits) ? 1 : 0, body.defaultBranch ?? current.defaultBranch, now()).run();
    c.set("audit", { action: "repo.config", target: "repo", keys: body });
    return reply(c, "PUT /api/repo/config", publicConfig(await repoConfig(c.env)));
  });
}
