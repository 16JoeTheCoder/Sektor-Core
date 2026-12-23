/** Auto-Updater, AES-GCM encrypted tokens, R2 D1 backups, atomic content revert, and health check. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Hono } from "hono";
import { z } from "zod";
import {
  APP_VERSION, backupTriggerSchema, compareSemver, findAvailableUpdate, releaseManifestSchema,
  revertRequestSchema, sha256Hex, updaterConfigInputSchema, upgradeRequestSchema, validateBackupBundle,
  type BackupBundle, type BackupRecord, type BackupTrigger, type ReleaseChannel, type ReleaseManifest,
  type RevertResult, type UpdaterConfigStatus, type UpgradeJobStatus, type UpgradeJobStep, type VersionsStatus,
} from "@sektor/core";
import { iterations } from "./auth";
import { bumpVersion, newId, now, parse, rows } from "./db";
import { ApiException, notFound, readBody, reply, type AppEnv } from "./http";
import { randomBytes, toBase64 } from "./random";
import { invalidateBriefCache } from "./sectors";

interface SektorVersionsEnvExt {
  SEKTOR_RELEASE_MANIFEST_URL?: string;
  SEKTOR_MOCK_LATEST_VERSION?: string;
  SEKTOR_ENCRYPTION_KEY?: string;
}
const envString = (env: Env, key: keyof SektorVersionsEnvExt): string | undefined =>
  (env as Env & SektorVersionsEnvExt)[key]?.trim() || undefined;

const MANIFEST_CACHE_KEY = "sektor:release-manifest:v1";
const MANIFEST_TTL_SECONDS = 600; // 10 minutes
const DEFAULT_RELEASE_MANIFEST_URL = "https://raw.githubusercontent.com/16JoeTheCoder/Sektor/main/release-manifest.json";
const FALLBACK_RELEASE_MANIFEST: ReleaseManifest = {
  schemaVersion: 1,
  latest: APP_VERSION,
  latestBeta: APP_VERSION,
  releases: [{
    version: APP_VERSION,
    channel: "stable",
    tag: `v${APP_VERSION}`,
    releasedAt: "2026-12-20T00:00:00Z",
    minCompatVersion: "2.0.0",
    breaking: false,
    notes: ["Sektor core runtime release."],
  }],
};
const BACKUP_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** Explicit static allowlist of tables & columns included in R2 backups and atomic revert. Auth tables are NEVER included. */
const TABLE_COLUMNS = {
  sektor_schemas: ["id", "manifest", "hash", "updated_at"],
  sektor_pages: ["slug", "title", "status", "rev", "draft_sections", "live_sections", "seo", "live_seo", "live_title", "launch_score", "sort_order", "updated_at"],
  sektor_page_revisions: ["slug", "rev", "title", "kind", "author", "launch_score", "sections", "seo", "created_at"],
  sektor_blog_posts: ["slug", "title", "excerpt", "body", "cover", "tags", "author", "seo", "status", "rev", "seo_score", "reading_minutes", "published_at", "updated_at"],
  sektor_media: ["id", "r2_key", "content_hash", "filename", "mime", "bytes", "width", "height", "focal_x", "focal_y", "alt", "tags", "created_at"],
  sektor_facts: ["key", "label", "type", "value", "updated_at"],
  sektor_facts_refs: ["fact_key", "page_slug"],
  sektor_theme: ["id", "tokens", "rev", "updated_at"],
  sektor_modules: ["slug", "id", "label", "icon", "grp", "enabled", "sort_order", "built_in", "fields", "config", "updated_at"],
  sektor_module_records: ["id", "module_slug", "data", "rev", "status", "updated_at"],
  sektor_sector_installs: ["slug", "version", "tier", "enabled", "pinned", "archived", "manifest", "config", "installed_at", "updated_at"],
  sektor_admin_prefs: ["id", "theme_id", "updated_at"],
  sektor_memory_decisions: ["id", "topic", "decision", "author", "created_at"],
} as const;

type BackupTableName = keyof typeof TABLE_COLUMNS;

/** Ordered for INSERT (parent sektor_modules before child sektor_module_records). Reversed for DELETE. */
const RESTORE_ORDER: readonly BackupTableName[] = [
  "sektor_schemas",
  "sektor_pages",
  "sektor_page_revisions",
  "sektor_blog_posts",
  "sektor_media",
  "sektor_facts",
  "sektor_facts_refs",
  "sektor_theme",
  "sektor_modules",
  "sektor_module_records",
  "sektor_sector_installs",
  "sektor_admin_prefs",
  "sektor_memory_decisions",
];

/* ---------------------------- AES-GCM encryption ---------------------------- */

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

const toHex = (bytes: Uint8Array): string => {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
};

const fromHex = (hex: string): Uint8Array<ArrayBuffer> => {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
};

async function getEncryptionKey(env: Env): Promise<{ key: CryptoKey; hardened: boolean }> {
  const configured = envString(env, "SEKTOR_ENCRYPTION_KEY");
  if (configured) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(configured));
    const key = await crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
    return { key, hardened: true };
  }

  let row = await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'updater_enc_key'").first<{ value: string }>();
  if (!row?.value || !/^[a-f0-9]{64}$/i.test(row.value)) {
    const generated = toHex(randomBytes(32));
    await env.DB.prepare(
      "INSERT OR IGNORE INTO sektor_meta (key, value) VALUES ('updater_enc_key', ?1)",
    ).bind(generated).run();
    row = await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'updater_enc_key'").first<{ value: string }>();
  }
  const keyBytes = fromHex(row?.value ?? toHex(randomBytes(32)));
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, hardened: false };
}

async function encryptSecret(env: Env, plaintext: string): Promise<string> {
  if (!plaintext) return "";
  const { key } = await getEncryptionKey(env);
  const iv = randomBytes(12);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext)),
  );
  const combined = new Uint8Array(iv.byteLength + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(ciphertext, iv.byteLength);
  return `v1:${toBase64(combined)}`;
}

async function decryptSecret(env: Env, stored: string): Promise<string> {
  if (!stored || !stored.startsWith("v1:")) return "";
  const { key } = await getEncryptionKey(env);
  const combined = fromBase64(stored.slice(3));
  if (combined.byteLength <= 12) return "";
  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(plain);
}

/* ---------------------------- release manifest ---------------------------- */

function parsedBundledManifest(): ReleaseManifest {
  const parsed = releaseManifestSchema.safeParse(FALLBACK_RELEASE_MANIFEST);
  if (!parsed.success) {
    throw new ApiException("INTERNAL", "Fallback release manifest is invalid.");
  }
  return parsed.data;
}

async function loadReleaseManifest(env: Env, force = false): Promise<ReleaseManifest> {
  const fallback = parsedBundledManifest();
  const remoteUrl = envString(env, "SEKTOR_RELEASE_MANIFEST_URL") ?? DEFAULT_RELEASE_MANIFEST_URL;

  if (!force) {
    const cached = await env.KV.get(MANIFEST_CACHE_KEY).catch(() => null);
    if (cached) {
      try {
        const parsed = releaseManifestSchema.safeParse(JSON.parse(cached));
        if (parsed.success) return parsed.data;
      } catch {
        // Fall through to remote fetch
      }
    }
  }

  try {
    const res = await fetch(remoteUrl, {
      headers: { Accept: "application/json", "User-Agent": `Sektor/${APP_VERSION}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return fallback;
    const json: unknown = await res.json();
    const parsed = releaseManifestSchema.safeParse(json);
    if (!parsed.success) return fallback;
    await env.KV.put(MANIFEST_CACHE_KEY, JSON.stringify(parsed.data), { expirationTtl: MANIFEST_TTL_SECONDS }).catch(() => {});
    return parsed.data;
  } catch {
    return fallback;
  }
}

/* ---------------------------- config, backups, jobs helpers ---------------------------- */

interface UpdaterConfigRow {
  id: string;
  channel: ReleaseChannel;
  auto_backup: number;
  github_repo: string;
  github_workflow: string;
  github_token_enc: string;
  cf_account_id: string;
  cf_script_name: string;
  cf_token_enc: string;
  updated_at: string;
}

interface BackupRow {
  id: string;
  r2_key: string;
  app_version: string;
  trigger: BackupTrigger;
  sha256: string;
  bytes: number;
  table_counts: string;
  created_at: string;
  created_by: string;
}

interface UpgradeJobRow {
  id: string;
  from_version: string;
  target_version: string;
  status: UpgradeJobStep;
  backup_id: string | null;
  message: string;
  manual_command: string | null;
  workflow_run_url: string | null;
  started_at: string;
  updated_at: string;
}

const toConfigStatus = (row: UpdaterConfigRow | null, hardened: boolean): UpdaterConfigStatus => ({
  channel: row?.channel === "beta" ? "beta" : "stable",
  autoBackup: row ? row.auto_backup === 1 : true,
  githubRepo: row?.github_repo ?? "",
  githubWorkflow: row?.github_workflow || "sektor-upgrade.yml",
  githubConfigured: Boolean(row?.github_repo && row?.github_token_enc),
  cfAccountId: row?.cf_account_id ?? "",
  cfScriptName: row?.cf_script_name ?? "",
  cfConfigured: Boolean(row?.cf_account_id && row?.cf_script_name && row?.cf_token_enc),
  encryptionKeyHardened: hardened,
  updatedAt: row?.updated_at ?? null,
});

const toBackupRecord = (row: BackupRow): BackupRecord => ({
  id: row.id,
  r2Key: row.r2_key,
  appVersion: row.app_version,
  trigger: row.trigger,
  sha256: row.sha256,
  bytes: row.bytes,
  tableCounts: parse<Record<string, number>>(row.table_counts),
  createdAt: row.created_at,
  createdBy: row.created_by,
});

const toJobStatus = (row: UpgradeJobRow): UpgradeJobStatus => ({
  id: row.id,
  fromVersion: row.from_version,
  targetVersion: row.target_version,
  status: row.status,
  backupId: row.backup_id,
  message: row.message,
  ...(row.manual_command ? { manualCommand: row.manual_command } : {}),
  ...(row.workflow_run_url ? { workflowRunUrl: row.workflow_run_url } : {}),
  startedAt: row.started_at,
  updatedAt: row.updated_at,
});

/** Snapshots all allowed content/sector/theme/config tables (NEVER auth tables) to R2 and records metadata in D1. */
export async function createBackup(env: Env, trigger: BackupTrigger, createdBy: string): Promise<BackupRecord> {
  const results = await env.DB.batch(
    RESTORE_ORDER.map((table) => env.DB.prepare(`SELECT * FROM ${table}`)),
  );
  const tables: Record<string, Record<string, unknown>[]> = {};
  const tableCounts: Record<string, number> = {};
  for (let i = 0; i < RESTORE_ORDER.length; i++) {
    const table = RESTORE_ORDER[i]!;
    const tableRows = rows<Record<string, unknown>>(results[i]);
    tables[table] = tableRows;
    tableCounts[table] = tableRows.length;
  }

  const createdAt = now();
  const bundle: BackupBundle = {
    schemaVersion: 1,
    appVersion: APP_VERSION,
    createdAt,
    trigger,
    tables,
  };

  const json = JSON.stringify(bundle);
  const bytes = new TextEncoder().encode(json);
  const digest = await sha256Hex(bytes);
  const id = newId("bkp");
  const r2Key = `backups/${id}.json`;

  await env.MEDIA.put(r2Key, bytes, {
    httpMetadata: { contentType: "application/json; charset=utf-8" },
    customMetadata: { backupId: id, appVersion: APP_VERSION, trigger, sha256: digest },
  });

  await env.DB.prepare(
    `INSERT INTO sektor_backups (id, r2_key, app_version, trigger, sha256, bytes, table_counts, created_at, created_by)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`,
  ).bind(id, r2Key, APP_VERSION, trigger, digest, bytes.byteLength, JSON.stringify(tableCounts), createdAt, createdBy).run();

  return {
    id,
    r2Key,
    appVersion: APP_VERSION,
    trigger,
    sha256: digest,
    bytes: bytes.byteLength,
    tableCounts,
    createdAt,
    createdBy,
  };
}

async function readAndVerifyBackupBundle(env: Env, id: string): Promise<{ row: BackupRow; rawJson: string; bundle: BackupBundle }> {
  if (!BACKUP_ID_RE.test(id)) {
    throw new ApiException("BAD_REQUEST", "Invalid backup ID format.");
  }
  const row = await env.DB.prepare("SELECT * FROM sektor_backups WHERE id = ?1").bind(id).first<BackupRow>();
  if (!row) throw notFound(`Backup "${id}"`);

  const obj = await env.MEDIA.get(row.r2_key);
  if (!obj) throw notFound(`Backup file for "${id}"`);

  const rawJson = await obj.text();
  const actualHash = await sha256Hex(rawJson);
  if (actualHash !== row.sha256.toLowerCase()) {
    throw new ApiException("INTERNAL", "Backup integrity verification failed (SHA-256 mismatch).");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    throw new ApiException("VALIDATION", "Backup file is not valid JSON.");
  }

  const validated = validateBackupBundle(parsedJson);
  if (!validated.ok) {
    throw new ApiException("VALIDATION", validated.reason, validated.issues);
  }
  return { row, rawJson, bundle: validated.bundle };
}

const SQL_IDENT_RE = /^[a-z_][a-z0-9_]*$/;

function buildRestoreStatements(env: Env, bundle: BackupBundle): { statements: D1PreparedStatement[]; restoredTables: Record<string, number> } {
  const statements: D1PreparedStatement[] = [];
  const restoredTables: Record<string, number> = {};

  // Delete in reverse order so child table sektor_module_records is cleared before parent sektor_modules.
  for (const table of [...RESTORE_ORDER].reverse()) {
    if (!SQL_IDENT_RE.test(table)) throw new ApiException("VALIDATION", `Invalid table identifier "${table}".`);
    if (Object.hasOwn(bundle.tables, table)) {
      statements.push(env.DB.prepare(`DELETE FROM ${table}`));
    }
  }

  // Insert in forward order with strictly whitelisted static table + column identifiers and parameterized values.
  for (const table of RESTORE_ORDER) {
    const tableRows = bundle.tables[table];
    if (!tableRows) continue;
    restoredTables[table] = tableRows.length;
    const allowedCols = TABLE_COLUMNS[table];
    for (const rowObj of tableRows) {
      const cols = allowedCols.filter((col) => SQL_IDENT_RE.test(col) && Object.hasOwn(rowObj, col));
      if (cols.length === 0) continue;
      const placeholders = cols.map((_, idx) => `?${idx + 1}`).join(", ");
      const values = cols.map((col) => {
        const val = rowObj[col];
        return val === undefined ? null : val;
      });
      statements.push(
        env.DB.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})`).bind(...values),
      );
    }
  }

  statements.push(bumpVersion(env));
  return { statements, restoredTables };
}

async function triggerCloudflareRollback(env: Env, config: UpdaterConfigRow): Promise<boolean> {
  if (!config.cf_account_id || !config.cf_script_name || !config.cf_token_enc) return false;
  try {
    const cfToken = await decryptSecret(env, config.cf_token_enc);
    if (!cfToken) return false;
    const base = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.cf_account_id)}/workers/scripts/${encodeURIComponent(config.cf_script_name)}`;
    const listRes = await fetch(`${base}/deployments`, {
      headers: { Authorization: `Bearer ${cfToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!listRes.ok) return false;
    const payload = (await listRes.json()) as { result?: { deployments?: { id?: string; versions?: { version_id?: string; percentage?: number }[] }[] } };
    const deployments = payload.result?.deployments ?? [];
    const previous = deployments[1];
    const versionId = previous?.versions?.[0]?.version_id;
    if (!versionId) return false;

    const rollbackRes = await fetch(`${base}/deployments`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        strategy: "percentage",
        versions: [{ version_id: versionId, percentage: 100 }],
        annotations: { "workers/message": "Sektor atomic revert rollback" },
      }),
      signal: AbortSignal.timeout(8000),
    });
    return rollbackRes.ok;
  } catch {
    return false;
  }
}

/* ---------------------------- routes ---------------------------- */

const backupCreateBodySchema = z.strictObject({
  trigger: backupTriggerSchema.optional(),
});

/** Public unauthenticated health endpoint registered before requireAuth. */
export function registerHealth(app: Hono<AppEnv>): void {
  app.get("/api/health", async (c) => {
    const [ping, sectorRows] = await c.env.DB.batch([
      c.env.DB.prepare("SELECT 1 AS ok"),
      c.env.DB.prepare("SELECT slug FROM sektor_sector_installs WHERE enabled = 1 AND archived = 0 ORDER BY slug"),
    ]);
    const dbOk = rows<{ ok: number }>(ping)[0]?.ok === 1;
    const installedSectors = rows<{ slug: string }>(sectorRows).map((r) => r.slug);
    return reply(c, "GET /api/health", {
      ok: true,
      version: APP_VERSION,
      db: dbOk ? "ok" : "error",
      installedSectors,
      pbkdf2Iters: iterations(c.env),
    });
  });
}

/** Authenticated versions, updater config, R2 backups, upgrade jobs, and atomic revert routes. */
export function registerVersions(app: Hono<AppEnv>): void {
  app.get("/api/versions/status", async (c) => {
    const force = c.req.query("force") === "1" || c.req.query("force") === "true";
    const [manifest, configRow, hashRow, backupRows, jobRows] = await Promise.all([
      loadReleaseManifest(c.env, force),
      c.env.DB.prepare("SELECT * FROM sektor_updater_config WHERE id = 'default'").first<UpdaterConfigRow>(),
      c.env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'last_hash_ms'").first<{ value: string }>(),
      c.env.DB.prepare("SELECT * FROM sektor_backups ORDER BY created_at DESC LIMIT 30").all<BackupRow>(),
      c.env.DB.prepare("SELECT * FROM sektor_upgrade_jobs ORDER BY started_at DESC LIMIT 20").all<UpgradeJobRow>(),
    ]);

    const hardened = Boolean(envString(c.env, "SEKTOR_ENCRYPTION_KEY"));
    const config = toConfigStatus(configRow, hardened);
    const update = findAvailableUpdate(APP_VERSION, manifest, config.channel, envString(c.env, "SEKTOR_MOCK_LATEST_VERSION"));
    const parsedHashMs = hashRow ? Number.parseFloat(hashRow.value) : Number.NaN;

    const status: VersionsStatus = {
      currentVersion: APP_VERSION,
      latestVersion: update.latestVersion,
      latestRelease: update.latestRelease,
      updateAvailable: update.updateAvailable,
      channel: config.channel,
      releases: update.releases,
      pbkdf2Iters: iterations(c.env),
      lastHashMs: Number.isFinite(parsedHashMs) ? parsedHashMs : null,
      config,
      backups: rows<BackupRow>(backupRows).map(toBackupRecord),
      jobs: rows<UpgradeJobRow>(jobRows).map(toJobStatus),
    };
    return reply(c, "GET /api/versions/status", status);
  });

  app.put("/api/versions/config", async (c) => {
    const body = await readBody(c, updaterConfigInputSchema, 16_384);
    const existing = await c.env.DB.prepare("SELECT * FROM sektor_updater_config WHERE id = 'default'").first<UpdaterConfigRow>();

    const channel: ReleaseChannel = body.channel ?? (existing?.channel === "beta" ? "beta" : "stable");
    const autoBackup = body.autoBackup ?? (existing ? existing.auto_backup === 1 : true);
    const githubRepo = body.githubRepo !== undefined ? body.githubRepo.trim() : (existing?.github_repo ?? "");
    const githubWorkflow = body.githubWorkflow !== undefined
      ? (body.githubWorkflow.trim() || "sektor-upgrade.yml")
      : (existing?.github_workflow || "sektor-upgrade.yml");
    const cfAccountId = body.cfAccountId !== undefined ? body.cfAccountId.trim() : (existing?.cf_account_id ?? "");
    const cfScriptName = body.cfScriptName !== undefined ? body.cfScriptName.trim() : (existing?.cf_script_name ?? "");

    if (githubRepo && !GITHUB_REPO_RE.test(githubRepo)) {
      throw new ApiException("VALIDATION", 'githubRepo must be in "owner/repo" format.');
    }

    let githubTokenEnc = existing?.github_token_enc ?? "";
    if (body.githubToken !== undefined) {
      githubTokenEnc = body.githubToken.trim() === "" ? "" : await encryptSecret(c.env, body.githubToken.trim());
    }

    let cfTokenEnc = existing?.cf_token_enc ?? "";
    if (body.cfToken !== undefined) {
      cfTokenEnc = body.cfToken.trim() === "" ? "" : await encryptSecret(c.env, body.cfToken.trim());
    }

    const updatedAt = now();
    await c.env.DB.prepare(
      `INSERT INTO sektor_updater_config (id, channel, auto_backup, github_repo, github_workflow, github_token_enc, cf_account_id, cf_script_name, cf_token_enc, updated_at)
       VALUES ('default', ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
       ON CONFLICT (id) DO UPDATE SET
         channel = excluded.channel,
         auto_backup = excluded.auto_backup,
         github_repo = excluded.github_repo,
         github_workflow = excluded.github_workflow,
         github_token_enc = excluded.github_token_enc,
         cf_account_id = excluded.cf_account_id,
         cf_script_name = excluded.cf_script_name,
         cf_token_enc = excluded.cf_token_enc,
         updated_at = excluded.updated_at`,
    ).bind(channel, autoBackup ? 1 : 0, githubRepo, githubWorkflow, githubTokenEnc, cfAccountId, cfScriptName, cfTokenEnc, updatedAt).run();

    const hardened = Boolean(envString(c.env, "SEKTOR_ENCRYPTION_KEY"));
    const updatedRow: UpdaterConfigRow = {
      id: "default",
      channel,
      auto_backup: autoBackup ? 1 : 0,
      github_repo: githubRepo,
      github_workflow: githubWorkflow,
      github_token_enc: githubTokenEnc,
      cf_account_id: cfAccountId,
      cf_script_name: cfScriptName,
      cf_token_enc: cfTokenEnc,
      updated_at: updatedAt,
    };

    c.set("audit", { action: "versions.config", target: "updater_config", keys: { channel, autoBackup, githubRepo, githubWorkflow, cfAccountId, cfScriptName } });
    return reply(c, "PUT /api/versions/config", toConfigStatus(updatedRow, hardened));
  });

  app.post("/api/versions/backups", async (c) => {
    const body = await readBody(c, backupCreateBodySchema, 4096);
    const trigger: BackupTrigger = body.trigger ?? "manual";
    const record = await createBackup(c.env, trigger, c.get("principal").label);
    c.set("audit", { action: "versions.backup.create", target: `backup:${record.id}`, keys: { trigger } });
    return reply(c, "POST /api/versions/backups", record, 201);
  });

  app.get("/api/versions/backups/:id/download", async (c) => {
    const id = c.req.param("id");
    const { row, rawJson } = await readAndVerifyBackupBundle(c.env, id);
    return c.body(rawJson, 200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="sektor-backup-${row.id}.json"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
  });

  app.post("/api/versions/upgrade", async (c) => {
    const body = await readBody(c, upgradeRequestSchema, 8192);
    const configRow = await c.env.DB.prepare("SELECT * FROM sektor_updater_config WHERE id = 'default'").first<UpdaterConfigRow>();
    const channel: ReleaseChannel = configRow?.channel === "beta" ? "beta" : "stable";
    const manifest = await loadReleaseManifest(c.env, true);
    const update = findAvailableUpdate(APP_VERSION, manifest, channel, envString(c.env, "SEKTOR_MOCK_LATEST_VERSION"));
    const targetVersion = body.targetVersion ?? update.latestVersion;
    const manualCommand = `corepack pnpm --filter @sektor/cli exec sektor upgrade --to ${targetVersion}`;

    const jobId = newId("upg");
    const startedAt = now();
    await c.env.DB.prepare(
      `INSERT INTO sektor_upgrade_jobs (id, from_version, target_version, status, backup_id, message, manual_command, workflow_run_url, started_at, updated_at)
       VALUES (?1, ?2, ?3, 'backing_up', NULL, 'Creating pre-upgrade R2 backup...', ?4, NULL, ?5, ?5)`,
    ).bind(jobId, APP_VERSION, targetVersion, manualCommand, startedAt).run();

    const updateJob = async (
      status: UpgradeJobStep,
      message: string,
      opts: { backupId?: string | null; manualCommand?: string | null; workflowRunUrl?: string | null } = {},
    ): Promise<UpgradeJobStatus> => {
      const updatedAt = now();
      await c.env.DB.prepare(
        `UPDATE sektor_upgrade_jobs SET
           status = ?2,
           backup_id = COALESCE(?3, backup_id),
           message = ?4,
           manual_command = COALESCE(?5, manual_command),
           workflow_run_url = COALESCE(?6, workflow_run_url),
           updated_at = ?7
         WHERE id = ?1`,
      ).bind(jobId, status, opts.backupId ?? null, message, opts.manualCommand ?? null, opts.workflowRunUrl ?? null, updatedAt).run();
      const row = await c.env.DB.prepare("SELECT * FROM sektor_upgrade_jobs WHERE id = ?1").bind(jobId).first<UpgradeJobRow>();
      if (!row) throw new ApiException("INTERNAL", "Upgrade job disappeared.");
      return toJobStatus(row);
    };

    // Step 1: Pre-upgrade R2 backup
    let backupId: string | null = null;
    if (!body.skipBackup) {
      const backup = await createBackup(c.env, "pre-upgrade", c.get("principal").label);
      backupId = backup.id;
    }

    // Step 2: Compatibility check
    await updateJob("checking_compat", `Checking compatibility for Sektor v${targetVersion}...`, { backupId });
    const releaseEntry = update.releases.find((entry) => entry.version === targetVersion);
    if (releaseEntry?.minCompatVersion && compareSemver(APP_VERSION, releaseEntry.minCompatVersion) < 0) {
      const failed = await updateJob(
        "failed",
        `Cannot upgrade directly from ${APP_VERSION} to ${targetVersion}; minimum compatible version is ${releaseEntry.minCompatVersion}.`,
        { backupId, manualCommand },
      );
      c.set("audit", { action: "versions.upgrade", target: `upgrade:${jobId}`, keys: body });
      return reply(c, "POST /api/versions/upgrade", failed);
    }

    // Step 3: Dispatch GitHub Actions workflow OR return manual_required with backup + CLI command
    const hasGithub = Boolean(configRow?.github_repo && GITHUB_REPO_RE.test(configRow.github_repo) && configRow.github_token_enc);
    if (!hasGithub || !configRow) {
      const manual = await updateJob(
        "manual_required",
        backupId
          ? `Pre-upgrade backup ${backupId} saved to R2. Configure GitHub Actions in Updater Settings or run the CLI upgrade command.`
          : `GitHub Actions is not configured. Run the CLI upgrade command to upgrade to v${targetVersion}.`,
        { backupId, manualCommand },
      );
      c.set("audit", { action: "versions.upgrade", target: `upgrade:${jobId}`, keys: body });
      return reply(c, "POST /api/versions/upgrade", manual);
    }

    await updateJob("dispatching", `Dispatching GitHub Actions workflow for v${targetVersion}...`, { backupId });
    const workflow = configRow.github_workflow || "sektor-upgrade.yml";
    const workflowRunUrl = `https://github.com/${configRow.github_repo}/actions/workflows/${encodeURIComponent(workflow)}`;
    try {
      const githubToken = await decryptSecret(c.env, configRow.github_token_enc);
      const dispatchRes = await fetch(
        `https://api.github.com/repos/${configRow.github_repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`,
        {
          method: "POST",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${githubToken}`,
            "Content-Type": "application/json",
            "User-Agent": `Sektor-Updater/${APP_VERSION}`,
            "X-GitHub-Api-Version": "2022-11-28",
          },
          body: JSON.stringify({
            ref: "main",
            inputs: { target_version: targetVersion },
          }),
          signal: AbortSignal.timeout(10_000),
        },
      );
      if (dispatchRes.ok) {
        const completed = await updateJob(
          "completed",
          `Dispatched ${workflow} on ${configRow.github_repo} for Sektor v${targetVersion}.`,
          { backupId, workflowRunUrl },
        );
        c.set("audit", { action: "versions.upgrade", target: `upgrade:${jobId}`, keys: body });
        return reply(c, "POST /api/versions/upgrade", completed);
      }
      const failed = await updateJob(
        "failed",
        `GitHub Actions dispatch returned HTTP ${dispatchRes.status}. You can still upgrade manually via CLI.`,
        { backupId, manualCommand, workflowRunUrl },
      );
      c.set("audit", { action: "versions.upgrade", target: `upgrade:${jobId}`, keys: body });
      return reply(c, "POST /api/versions/upgrade", failed);
    } catch {
      const failed = await updateJob(
        "failed",
        "GitHub Actions dispatch timed out or could not be reached. You can still upgrade manually via CLI.",
        { backupId, manualCommand, workflowRunUrl },
      );
      c.set("audit", { action: "versions.upgrade", target: `upgrade:${jobId}`, keys: body });
      return reply(c, "POST /api/versions/upgrade", failed);
    }
  });

  app.get("/api/versions/jobs/:id", async (c) => {
    const id = c.req.param("id");
    const row = await c.env.DB.prepare("SELECT * FROM sektor_upgrade_jobs WHERE id = ?1").bind(id).first<UpgradeJobRow>();
    if (!row) throw notFound(`Upgrade job "${id}"`);
    return reply(c, "GET /api/versions/jobs/:id", toJobStatus(row));
  });

  app.post("/api/versions/revert", async (c) => {
    const body = await readBody(c, revertRequestSchema, 4096);
    const { bundle } = await readAndVerifyBackupBundle(c.env, body.backupId);

    // Always create a safety pre-revert snapshot first before modifying any table.
    const preRevert = await createBackup(c.env, "pre-revert", c.get("principal").label);

    const { statements, restoredTables } = buildRestoreStatements(c.env, bundle);
    await c.env.DB.batch(statements);
    await invalidateBriefCache(c.env);

    let workerRollbackTriggered = false;
    if (body.rollbackWorker) {
      const configRow = await c.env.DB.prepare("SELECT * FROM sektor_updater_config WHERE id = 'default'").first<UpdaterConfigRow>();
      if (configRow) {
        workerRollbackTriggered = await triggerCloudflareRollback(c.env, configRow);
      }
    }

    const result: RevertResult = {
      reverted: true,
      restoredBackupId: body.backupId,
      preRevertBackupId: preRevert.id,
      restoredTables,
      workerRollbackTriggered,
      ...(workerRollbackTriggered ? {} : { rollbackCommand: "corepack pnpm --filter @sektor/app exec wrangler rollback" }),
    };
    c.set("audit", { action: "versions.revert", target: `backup:${body.backupId}`, keys: body });
    return reply(c, "POST /api/versions/revert", result);
  });
}
