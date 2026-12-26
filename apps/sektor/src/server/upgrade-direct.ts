/**
 * v2.4.0 direct upgrade: Sektor upgrades itself through the Cloudflare API, with no GitHub repository and no CLI.
 * Experimental and OFF by default. The browser drives one short step per request so each request stays inside the
 * Workers Free limits (10 ms CPU, 50 subrequests): verify the signed release, stage each file in R2, back up D1,
 * upload static assets, upload a new Worker version (not deployed), probe it on its preview URL, and only after the
 * owner presses Promote, deploy it at 100 % and verify the live site, rolling back on failure.
 */
import {
  APP_VERSION, canDo, compareSemver, directUpgradeStartSchema, directUpgradeStepSchema, releaseHostAllowed, sha256Hex, verifyRelease, verifyReleaseSignature,
  type ConnectionMode, type DirectUpgradeJob, type DirectUpgradeStep, type SignedReleaseManifest,
} from "@sektor/core";
import type { Hono } from "hono";
import { z } from "zod";
import { SCHEMA_VERSION } from "./bootstrap";
import { newId, now, parse } from "./db";
import { ApiException, readBody, reply, type AppEnv, type Principal } from "./http";
import { CUSTOM_CODE_SECTORS_SERVER } from "../sectors/custom/server";
import { sessionWithCaps } from "./auth";
import { decryptSecret, envFlag, envString } from "./secrets";
import { createBackup } from "./versions";

declare const __SEKTOR_SITE_OWNED_HASH__: string | undefined;
/** Hash of this build's site-owned files, injected by astro.config; "" when the define is missing (tests). */
export const SITE_OWNED_HASH = typeof __SEKTOR_SITE_OWNED_HASH__ === "string" ? __SEKTOR_SITE_OWNED_HASH__ : "";
const FLAG = "flag:direct_upgrade";
// Each asset is downloaded, hashed and base64-encoded in one request, so few per step keeps inside 10 ms CPU.
const ASSET_BATCH = 4;
const REAUTH_MS = 5 * 60_000;

interface JobRow { id: string; from_version: string; target_version: string; status: string; message: string; started_at: string; updated_at: string; step: DirectUpgradeStep; step_state: string; backup_id: string | null }
interface StepState {
  manifest?: SignedReleaseManifest; fileIndex?: number; assetJwt?: string; buckets?: string[][]; bucketIndex?: number; completionJwt?: string;
  previousVersionId?: string; versionId?: string; previewUrl?: string; failedStep?: string; probeTries?: number;
}
interface CfConfig { accountId: string; script: string; token: string }

const ORDER: DirectUpgradeStep[] = ["check", "fetch_manifest", "verify_sig", "fetch_file", "guard_custom", "backup", "assets_session", "assets_bucket", "upload_version", "probe", "awaiting_promote", "promote", "verify_live", "done"];
const mock = (env: Env) => envFlag(env, "SEKTOR_MOCK_CF");

function toJob(row: JobRow): DirectUpgradeJob {
  const state = parse<StepState>(row.step_state);
  const files = state.manifest?.modules.length ?? 0;
  const at = Math.max(0, ORDER.indexOf(row.step));
  return {
    id: row.id, fromVersion: row.from_version, targetVersion: row.target_version, step: row.step, message: row.message,
    progress: { done: row.step === "fetch_file" ? at + (state.fileIndex ?? 0) / Math.max(1, files) : at, total: ORDER.length - 1 },
    versionId: state.versionId ?? null, previewUrl: state.previewUrl ?? null, failedStep: state.failedStep ?? null, startedAt: row.started_at, updatedAt: row.updated_at,
  };
}

export async function connectionStatus(env: Env) {
  const row = await env.DB.prepare("SELECT connection_mode, cf_account_id, cf_script_name, cf_token_enc FROM sektor_updater_config WHERE id = 'default'")
    .first<{ connection_mode: ConnectionMode; cf_account_id: string; cf_script_name: string; cf_token_enc: string }>().catch(() => null);
  const flag = await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = ?1").bind(FLAG).first<{ value: string }>();
  return {
    mode: row?.connection_mode ?? "standalone", experimentalDirect: flag?.value === "1",
    cfConfigured: mock(env) || Boolean(row?.cf_account_id && row?.cf_script_name && row?.cf_token_enc),
    siteOwnedHash: SITE_OWNED_HASH, customCode: CUSTOM_CODE_SECTORS_SERVER.length > 0,
  };
}

async function cfConfig(env: Env): Promise<CfConfig> {
  if (mock(env)) return { accountId: "mock-account", script: "sektor", token: "mock" };
  const row = await env.DB.prepare("SELECT cf_account_id, cf_script_name, cf_token_enc FROM sektor_updater_config WHERE id = 'default'")
    .first<{ cf_account_id: string; cf_script_name: string; cf_token_enc: string }>();
  const token = row?.cf_token_enc ? await decryptSecret(env, row.cf_token_enc).catch(() => "") : "";
  if (!row?.cf_account_id || !row.cf_script_name || !token) throw new ApiException("BAD_REQUEST", "Save a Cloudflare account id, Worker name and API token in Settings → Versions first.");
  return { accountId: row.cf_account_id, script: row.cf_script_name, token };
}

/* ---------------- Cloudflare API (real or mocked) ---------------- */
type CfCall = (method: string, path: string, body?: BodyInit, headers?: Record<string, string>) => Promise<unknown>;
function cfClient(env: Env, cfg: CfConfig): CfCall {
  if (mock(env)) return mockCf(env);
  return async (method, path, body, headers = {}) => {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfg.accountId)}${path}`, {
      method, body, headers: { Authorization: `Bearer ${cfg.token}`, ...headers }, signal: AbortSignal.timeout(20_000),
    });
    const payload = (await res.json().catch(() => null)) as { success?: boolean; result?: unknown; errors?: { message?: string }[] } | null;
    if (!res.ok || payload?.success === false) throw new Error(payload?.errors?.[0]?.message ?? `Cloudflare answered ${res.status} for ${method} ${path}.`);
    return payload?.result;
  };
}

/** Deterministic Cloudflare stand-in for tests: keeps versions and deployments in KV. */
function mockCf(env: Env): CfCall {
  const key = "mockcf:state";
  type S = { versions: string[]; deployed: string; failPromoteVerify?: boolean };
  const load = async (): Promise<S> => (await env.KV.get<S>(key, "json")) ?? { versions: ["v-current"], deployed: "v-current" };
  const save = (s: S) => env.KV.put(key, JSON.stringify(s));
  return async (method, path, body) => {
    const s = await load();
    if (path.endsWith("/deployments") && method === "GET") return { deployments: [{ versions: [{ version_id: s.deployed, percentage: 100 }] }] };
    if (path.endsWith("/deployments") && method === "POST") { s.deployed = (JSON.parse(String(body)) as { versions: { version_id: string }[] }).versions[0]!.version_id; await save(s); return { id: "dep-mock" }; }
    if (path.endsWith("/assets-upload-session")) {
      const manifest = (JSON.parse(String(body)) as { manifest: Record<string, { hash: string }> }).manifest;
      const hashes = Object.values(manifest).map((m) => m.hash);
      return { jwt: "mock-upload-jwt", buckets: hashes.length ? [hashes.slice(0, ASSET_BATCH), ...(hashes.length > ASSET_BATCH ? [hashes.slice(ASSET_BATCH)] : [])] : [] };
    }
    if (path.startsWith("/workers/assets/upload")) return { jwt: "mock-completion-jwt" };
    if (path.endsWith("/versions") && method === "POST") { const id = `v-${crypto.randomUUID().slice(0, 8)}`; s.versions.push(id); await save(s); return { id, number: s.versions.length } }
    if (path === "/workers/subdomain") return { subdomain: "mock" };
    throw new Error(`Mock Cloudflare has no ${method} ${path}.`);
  };
}

/* ---------------- release files ---------------- */
function releaseUrl(env: Env, version: string, name: string): string {
  const base = mock(env) ? envString(env, "SEKTOR_RELEASE_BASE") : undefined;
  if (base) return `${base.replace(/\/+$/, "")}/v${version}/${name}`;
  return `https://github.com/16JoeTheCoder/Sektor/releases/download/v${version}/${encodeURIComponent(name)}`;
}

/** Fetches one release file, following at most 3 redirects and only to release hosts. */
async function fetchRelease(env: Env, url: string, maxBytes: number): Promise<ArrayBuffer> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    if (!(mock(env) && envString(env, "SEKTOR_RELEASE_BASE")) && !releaseHostAllowed(current)) throw new Error(`Refused to download from ${new URL(current).hostname}.`);
    const res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
    if (res.status >= 300 && res.status < 400) { const next = res.headers.get("Location"); if (!next) break; current = new URL(next, current).toString(); continue; }
    if (!res.ok) throw new Error(`Download failed (${res.status}) for ${current.split("/").pop()}.`);
    const length = Number(res.headers.get("Content-Length") ?? 0);
    if (length > maxBytes) throw new Error("The release file is larger than its manifest says.");
    const data = await res.arrayBuffer();
    if (data.byteLength > maxBytes) throw new Error("The release file is larger than its manifest says.");
    return data;
  }
  throw new Error("Too many redirects while downloading the release.");
}
const stageKey = (jobId: string, name: string) => `upgrade/${jobId}/${name}`;
const b64 = (data: ArrayBuffer) => { let s = ""; const bytes = new Uint8Array(data); for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };

/* ---------------- the step machine ---------------- */
/** Compare-and-set: a step only lands if the job is still where this request found it, so two overlapping requests
 * (a poll and a Promote click) can never both apply. */
async function saveFrom(env: Env, row: JobRow, step: DirectUpgradeStep, state: StepState, message: string, status = "running") {
  const result = await env.DB.prepare("UPDATE sektor_upgrade_jobs SET step = ?2, step_state = ?3, message = ?4, status = ?5, updated_at = ?6 WHERE id = ?1 AND step = ?7 AND updated_at = ?8")
    .bind(row.id, step, JSON.stringify(state), message, status, now(), row.step, row.updated_at).run();
  if (!result.meta.changes) throw new StaleStep();
}
class StaleStep extends Error { constructor() { super("Another request already moved this upgrade on."); } }

const testKeys = (env: Env): Record<string, string> => {
  const testKey = mock(env) ? envString(env, "SEKTOR_TEST_RELEASE_KEY") : undefined;
  return testKey && testKey.includes(":") ? { [testKey.split(":")[0]!]: testKey.slice(testKey.indexOf(":") + 1) } : {};
};

async function runStep(env: Env, origin: string, row: JobRow, principal: Principal, promote: boolean): Promise<void> {
  const save = (_env: Env, _id: string, step: DirectUpgradeStep, state: StepState, message: string, status = "running") => saveFrom(env, row, step, state, message, status);
  const state = parse<StepState>(row.step_state);
  const cfg = await cfConfig(env);
  const cf = cfClient(env, cfg);
  const scriptPath = `/workers/scripts/${encodeURIComponent(cfg.script)}`;
  const m = state.manifest;
  switch (row.step) {
    case "check": {
      const dep = (await cf("GET", `${scriptPath}/deployments`)) as { deployments?: { versions?: { version_id?: string }[] }[] };
      state.previousVersionId = dep.deployments?.[0]?.versions?.[0]?.version_id;
      if (!state.previousVersionId) throw new Error("Could not read the live Worker version, so a rollback would be impossible.");
      return save(env, row.id, "fetch_manifest", state, "Reading the release.");
    }
    case "fetch_manifest":
    case "verify_sig": {
      const raw = JSON.parse(new TextDecoder().decode(await fetchRelease(env, releaseUrl(env, row.target_version, "sektor-release.json"), 2 * 1024 * 1024)));
      const checked = await verifyRelease(raw, APP_VERSION, testKeys(env));
      if (!checked.ok) throw new Error(checked.reason);
      if (checked.manifest.version !== row.target_version) throw new Error("The release manifest names a different version.");
      if (Number(checked.manifest.schemaVersion) < Number(SCHEMA_VERSION)) throw new Error("The release would move the database schema backwards.");
      return save(env, row.id, "fetch_file", { ...state, manifest: checked.manifest, fileIndex: 0 }, "Signature verified. Downloading files.");
    }
    case "fetch_file": {
      const files = m!.modules;
      const i = state.fileIndex ?? 0;
      const file = files[i]!;
      const data = await fetchRelease(env, releaseUrl(env, row.target_version, file.file ?? file.name), file.size);
      if ((await sha256Hex(new Uint8Array(data))) !== file.sha256) throw new Error(`${file.name} does not match its signed hash.`);
      await env.MEDIA.put(stageKey(row.id, file.name), data, { httpMetadata: { contentType: file.type } });
      const nextIndex = i + 1;
      return nextIndex < files.length
        ? save(env, row.id, "fetch_file", { ...state, fileIndex: nextIndex }, `Downloaded ${nextIndex} of ${files.length} files.`)
        : save(env, row.id, "guard_custom", { ...state, fileIndex: nextIndex }, "All files verified.");
    }
    case "guard_custom": {
      // A direct upgrade replaces the whole bundle. It runs only when this site's own files are exactly those of the
      // release it is running now (checked against that release's signed manifest), and fails closed otherwise.
      const ownCode = "This site has its own pages, sections, styles or code. A direct upgrade would remove them, so use the CLI or GitHub upgrade.";
      if (CUSTOM_CODE_SECTORS_SERVER.length > 0 || !SITE_OWNED_HASH) throw new Error(ownCode);
      const runningRaw = JSON.parse(new TextDecoder().decode(await fetchRelease(env, releaseUrl(env, APP_VERSION, "sektor-release.json"), 2 * 1024 * 1024)));
      const running = await verifyReleaseSignature(runningRaw, testKeys(env));
      if (!running.ok) throw new Error(`Could not read the signed release this site runs (v${APP_VERSION}): ${running.reason}`);
      if (running.manifest.version !== APP_VERSION || !running.manifest.pristineSiteOwnedHash || running.manifest.pristineSiteOwnedHash !== SITE_OWNED_HASH) throw new Error(ownCode);
      return save(env, row.id, "backup", state, "Backing up your content.");
    }
    case "backup": {
      const backup = await createBackup(env, "pre-upgrade", principal.label);
      await env.DB.prepare("UPDATE sektor_upgrade_jobs SET backup_id = ?2 WHERE id = ?1").bind(row.id, backup.id).run();
      return save(env, row.id, "assets_session", state, `Backup ${backup.id} saved.`);
    }
    case "assets_session": {
      const manifest = Object.fromEntries(m!.assets.map((a) => [a.path, { hash: a.cfHash, size: a.size }]));
      const out = (await cf("POST", `${scriptPath}/assets-upload-session`, JSON.stringify({ manifest }), { "Content-Type": "application/json" })) as { jwt?: string; buckets?: string[][] };
      const buckets = out.buckets ?? [];
      if (buckets.length === 0) return save(env, row.id, "upload_version", { ...state, completionJwt: out.jwt }, "Assets already up to date.");
      return save(env, row.id, "assets_bucket", { ...state, assetJwt: out.jwt, buckets, bucketIndex: 0 }, `Uploading ${buckets.flat().length} assets.`);
    }
    case "assets_bucket": {
      const i = state.bucketIndex ?? 0;
      const bucket = state.buckets![i]!.slice(0, ASSET_BATCH);
      const form = new FormData();
      for (const hash of bucket) {
        const asset = m!.assets.find((a) => a.cfHash === hash);
        if (!asset) throw new Error("Cloudflare asked for an asset the release does not have.");
        const data = await fetchRelease(env, releaseUrl(env, row.target_version, asset.file), asset.size);
        if ((await sha256Hex(new Uint8Array(data))) !== asset.sha256) throw new Error(`${asset.path} does not match its signed hash.`);
        form.append(hash, new File([b64(data)], hash, { type: "application/null" }));
      }
      const out = (await cf("POST", "/workers/assets/upload?base64=true", form, { Authorization: `Bearer ${state.assetJwt}` })) as { jwt?: string };
      const next = i + 1;
      return next < state.buckets!.length
        ? save(env, row.id, "assets_bucket", { ...state, bucketIndex: next }, `Uploaded ${next} of ${state.buckets!.length} asset batches.`)
        : save(env, row.id, "upload_version", { ...state, completionJwt: out.jwt }, "Assets uploaded.");
    }
    case "upload_version": {
      const form = new FormData();
      const metadata = {
        main_module: m!.mainModule, compatibility_date: m!.compatibilityDate, compatibility_flags: m!.compatibilityFlags,
        // Bindings (D1, KV, R2, vars, secrets) are kept from the live version, so the new code sees the same data.
        keep_bindings: ["d1", "kv_namespace", "r2_bucket", "plain_text", "secret_text", "json", "ai", "vectorize", "assets"],
        ...(state.completionJwt ? { assets: { jwt: state.completionJwt, ...(m!.assetHeaders ? { config: { _headers: m!.assetHeaders } } : {}) } } : {}),
        annotations: { "workers/message": `Sektor direct upgrade to v${row.target_version}`, "workers/tag": `v${row.target_version}` },
      };
      form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
      for (const file of m!.modules) {
        const object = await env.MEDIA.get(stageKey(row.id, file.name));
        if (!object) throw new Error(`Staged file ${file.name} is missing.`);
        form.append(file.name, new File([await object.arrayBuffer()], file.name, { type: file.type }));
      }
      const out = (await cf("POST", `${scriptPath}/versions`, form)) as { id?: string };
      if (!out.id) throw new Error("Cloudflare did not return a version id.");
      const sub = (await cf("GET", "/workers/subdomain").catch(() => null)) as { subdomain?: string } | null;
      const previewUrl = mock(env) ? origin : sub?.subdomain ? `https://${out.id.slice(0, 8)}-${cfg.script}.${sub.subdomain}.workers.dev` : undefined;
      return save(env, row.id, "probe", { ...state, versionId: out.id, previewUrl, probeTries: 0 }, "New version uploaded, not live yet. Testing it.");
    }
    case "probe": {
      // The probe never migrates: ?probe=1 skips bootstrap, so the preview cannot touch production data.
      if (!state.previewUrl) return save(env, row.id, "awaiting_promote", state, "Preview URLs are off for this Worker, so the new version could not be tested before going live. Promote only if you accept that.");
      const res = await fetch(`${state.previewUrl}/api/health?probe=1`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
      const health = (await res?.json().catch(() => null)) as { data?: { version?: string; probe?: boolean } } | null;
      const versionOk = mock(env) || health?.data?.version === row.target_version;
      if (res?.ok && health?.data?.probe && versionOk) return save(env, row.id, "awaiting_promote", state, `v${row.target_version} answered on its preview. Press Promote to make it live.`);
      const tries = (state.probeTries ?? 0) + 1;
      if (tries < 5) return save(env, row.id, "probe", { ...state, probeTries: tries }, `Waiting for the preview to answer (${tries}/5).`);
      throw new Error("The new version did not answer on its preview URL. Nothing went live.");
    }
    case "awaiting_promote": {
      if (!promote) return; // only the owner's click promotes; the cron and repeat polls never do
      // Mark the promote first, so a failure from here on (even a timeout after Cloudflare accepted it) rolls back.
      await saveFrom(env, row, "promote", state, "Promoting.");
      row = { ...row, step: "promote", updated_at: (await env.DB.prepare("SELECT updated_at FROM sektor_upgrade_jobs WHERE id = ?1").bind(row.id).first<{ updated_at: string }>())!.updated_at };
      await cf("POST", `${scriptPath}/deployments`, JSON.stringify({ strategy: "percentage", versions: [{ version_id: state.versionId, percentage: 100 }], annotations: { "workers/message": `Sektor v${row.target_version}` } }), { "Content-Type": "application/json" });
      return saveFrom(env, row, "verify_live", { ...state, probeTries: 0 }, "Live. Checking the site.");
    }
    case "verify_live": {
      const res = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(10_000), headers: { "Cache-Control": "no-cache" } }).catch(() => null);
      const health = (await res?.json().catch(() => null)) as { data?: { version?: string } } | null;
      if (res?.ok && (mock(env) || health?.data?.version === row.target_version)) {
        for (const file of m!.modules) await env.MEDIA.delete(stageKey(row.id, file.name)).catch(() => undefined);
        return save(env, row.id, "done", state, `Upgraded to v${row.target_version}.`, "succeeded");
      }
      const tries = (state.probeTries ?? 0) + 1;
      if (tries < 4) return save(env, row.id, "verify_live", { ...state, probeTries: tries }, `Waiting for the live site (${tries}/4).`);
      throw new Error("The live site did not answer with the new version.");
    }
    default: return;
  }
}

async function fail(env: Env, row: JobRow, error: unknown): Promise<void> {
  if (error instanceof StaleStep) return; // the other request owns the job now
  const fresh = await env.DB.prepare("SELECT * FROM sektor_upgrade_jobs WHERE id = ?1").bind(row.id).first<JobRow>();
  if (!fresh || fresh.status !== "running") return;
  row = fresh;
  const state = parse<StepState>(row.step_state);
  const message = error instanceof Error ? error.message : "The step failed.";
  // From the promote onwards, any failure rolls back to the version that was live before the upgrade.
  if ((row.step === "promote" || row.step === "verify_live") && state.previousVersionId) {
    const cfg = await cfConfig(env);
    await cfClient(env, cfg)("POST", `/workers/scripts/${encodeURIComponent(cfg.script)}/deployments`, JSON.stringify({ strategy: "percentage", versions: [{ version_id: state.previousVersionId, percentage: 100 }] }), { "Content-Type": "application/json" }).catch(() => undefined);
    return saveFrom(env, row, "rolled_back", { ...state, failedStep: row.step }, `${message} Rolled back to the previous version.`, "failed").catch(() => undefined);
  }
  return saveFrom(env, row, "failed", { ...state, failedStep: row.step }, message, "failed").catch(() => undefined);
}

const connectionSchema = z.strictObject({ mode: z.enum(["standalone", "cli", "github"]), experimentalDirect: z.boolean().optional() });

export function registerDirectUpgrade(app: Hono<AppEnv>): void {
  const ownerOnly = (principal: Principal) => {
    const decision = canDo(principal, "upgrade.direct");
    if (!decision.ok) throw new ApiException("FORBIDDEN", decision.reason ?? "Only an owner can do this.");
  };
  /** Starting and promoting a direct upgrade need the owner's password within the last 5 minutes. */
  const recentPassword = async (env: Env, request: Request) => {
    const session = await sessionWithCaps(env, request);
    if (!session?.reauthAt || Date.now() - Date.parse(session.reauthAt) > REAUTH_MS) throw new ApiException("FORBIDDEN", "Confirm your password first (it stays confirmed for 5 minutes).", { reauth: true });
  };
  app.get("/api/versions/connection", async (c) => reply(c, "GET /api/versions/connection", await connectionStatus(c.env)));
  app.put("/api/versions/connection", async (c) => {
    ownerOnly(c.get("principal"));
    const body = await readBody(c, connectionSchema, 1024);
    const at = now();
    const statements = [
      c.env.DB.prepare("INSERT INTO sektor_updater_config (id, updated_at, connection_mode) VALUES ('default', ?1, ?2) ON CONFLICT(id) DO UPDATE SET connection_mode = excluded.connection_mode, updated_at = excluded.updated_at").bind(at, body.mode),
    ];
    if (body.experimentalDirect !== undefined) statements.push(c.env.DB.prepare("INSERT INTO sektor_meta (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(FLAG, body.experimentalDirect ? "1" : "0"));
    await c.env.DB.batch(statements);
    c.set("audit", { action: "versions.connection", target: "updater", keys: body });
    return reply(c, "PUT /api/versions/connection", { mode: body.mode });
  });
  app.post("/api/versions/upgrade/direct", async (c) => {
    const principal = c.get("principal");
    ownerOnly(principal);
    const status = await connectionStatus(c.env);
    if (!status.experimentalDirect) throw new ApiException("FORBIDDEN", "Turn on the experimental direct upgrade in Settings → Versions first.");
    await recentPassword(c.env, c.req.raw);
    const body = await readBody(c, directUpgradeStartSchema, 1024);
    if (compareSemver(body.targetVersion, APP_VERSION) <= 0) throw new ApiException("BAD_REQUEST", `v${body.targetVersion} is not newer than v${APP_VERSION}.`);
    const running = await c.env.DB.prepare("SELECT id FROM sektor_upgrade_jobs WHERE path = 'direct' AND status = 'running' AND updated_at > datetime('now', '-30 minutes')").first();
    if (running) throw new ApiException("CONFLICT", "A direct upgrade is already running.");
    await cfConfig(c.env);
    const id = newId("upg");
    const at = now();
    await c.env.DB.prepare("INSERT INTO sektor_upgrade_jobs (id, from_version, target_version, status, message, started_at, updated_at, path, step, step_state) VALUES (?1, ?2, ?3, 'running', 'Starting.', ?4, ?4, 'direct', 'check', '{}')")
      .bind(id, APP_VERSION, body.targetVersion, at).run();
    c.set("audit", { action: "versions.upgrade_direct", target: id, keys: { targetVersion: body.targetVersion } });
    const row = await c.env.DB.prepare("SELECT * FROM sektor_upgrade_jobs WHERE id = ?1").bind(id).first<JobRow>();
    return reply(c, "POST /api/versions/upgrade/direct", toJob(row!), 201);
  });
  app.post("/api/versions/upgrade/step", async (c) => {
    const principal = c.get("principal");
    ownerOnly(principal);
    const body = await readBody(c, directUpgradeStepSchema, 1024);
    const row = await c.env.DB.prepare("SELECT * FROM sektor_upgrade_jobs WHERE id = ?1 AND path = 'direct'").bind(body.jobId).first<JobRow>();
    if (!row) throw new ApiException("NOT_FOUND", "No such upgrade.");
    if (body.promote && row.step === "awaiting_promote") await recentPassword(c.env, c.req.raw);
    if (row.status === "running") {
      try { await runStep(c.env, new URL(c.req.url).origin, row, principal, body.promote === true); } catch (error) { await fail(c.env, row, error); }
    }
    const fresh = await c.env.DB.prepare("SELECT * FROM sektor_upgrade_jobs WHERE id = ?1").bind(row.id).first<JobRow>();
    return reply(c, "POST /api/versions/upgrade/step", toJob(fresh!));
  });
  app.get("/api/versions/upgrade/direct/:id", async (c) => {
    ownerOnly(c.get("principal"));
    const row = await c.env.DB.prepare("SELECT * FROM sektor_upgrade_jobs WHERE id = ?1 AND path = 'direct'").bind(c.req.param("id")).first<JobRow>();
    if (!row) throw new ApiException("NOT_FOUND", "No such upgrade.");
    return reply(c, "GET /api/versions/upgrade/direct/:id", toJob(row));
  });
}
