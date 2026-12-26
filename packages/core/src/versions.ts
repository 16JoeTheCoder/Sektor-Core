/** Semver parsing, update resolution, and backup bundle validation. Pure and browser-safe. */
import {
  BACKUP_EXCLUDED_TABLES, backupBundleSchema,
  type BackupBundle, type ReleaseChannel, type ReleaseEntry, type ReleaseManifest, type ValidationIssue,
} from "./contracts";
import { zodIssues } from "./schema";

export const APP_VERSION = "2.4.0";

export interface Semver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(input: string): Semver | null {
  const match = SEMVER_RE.exec(input.trim());
  if (!match) return null;
  return {
    major: Number.parseInt(match[1] ?? "0", 10),
    minor: Number.parseInt(match[2] ?? "0", 10),
    patch: Number.parseInt(match[3] ?? "0", 10),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

function comparePre(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i];
    const y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) return Number(x) < Number(y) ? -1 : 1;
    if (xNum) return -1;
    if (yNum) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/** Standard SemVer 2.0.0 comparison returning -1, 0, or 1. */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a === b ? 0 : a < b ? -1 : 1;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return comparePre(pa.prerelease, pb.prerelease);
}

export interface AvailableUpdate {
  latestVersion: string;
  latestRelease: ReleaseEntry | null;
  updateAvailable: boolean;
  releases: ReleaseEntry[];
}

export function findAvailableUpdate(
  currentVersion: string,
  manifest: ReleaseManifest,
  channel: ReleaseChannel,
  mockLatestVersion?: string,
): AvailableUpdate {
  const eligible = manifest.releases
    .filter((entry) => channel === "beta" || entry.channel === "stable")
    .slice();

  const mock = mockLatestVersion?.trim();
  if (mock && parseSemver(mock)) {
    const existing = eligible.find((entry) => entry.version === mock);
    if (!existing) {
      eligible.push({
        version: mock,
        channel,
        tag: `v${mock}`,
        releasedAt: new Date().toISOString(),
        minCompatVersion: currentVersion,
        breaking: false,
        notes: [
          `Sektor v${mock} update available (${channel} channel).`,
          "Includes core-only path-scoped upgrade support with automatic R2 pre-upgrade backup.",
        ],
      });
    }
  }

  eligible.sort((a, b) => compareSemver(b.version, a.version));

  let latestVersion = channel === "beta" ? (manifest.latestBeta ?? manifest.latest) : manifest.latest;
  if (eligible[0] && compareSemver(eligible[0].version, latestVersion) > 0) {
    latestVersion = eligible[0].version;
  }
  if (mock && parseSemver(mock) && compareSemver(mock, latestVersion) > 0) {
    latestVersion = mock;
  }

  const latestRelease = eligible.find((entry) => entry.version === latestVersion) ?? eligible[0] ?? null;
  const updateAvailable = compareSemver(latestVersion, currentVersion) > 0;

  return {
    latestVersion,
    latestRelease,
    updateAvailable,
    releases: eligible,
  };
}

export type BackupBundleValidation =
  | { ok: true; bundle: BackupBundle }
  | { ok: false; reason: string; issues?: ValidationIssue[] };

const EXCLUDED_SET = new Set<string>(BACKUP_EXCLUDED_TABLES);

/** Enforces schemaVersion === 1 and rejects any excluded auth/session/token tables. */
export function validateBackupBundle(input: unknown): BackupBundleValidation {
  const parsed = backupBundleSchema.safeParse(input);
  if (!parsed.success) {
    const issues = zodIssues(parsed.error);
    return {
      ok: false,
      reason: issues[0] ? `${issues[0].path ? `${issues[0].path}: ` : ""}${issues[0].message}` : "Invalid backup bundle.",
      issues,
    };
  }
  const bundle = parsed.data;
  if (bundle.schemaVersion !== 1) {
    return { ok: false, reason: `Unsupported backup schemaVersion: ${String(bundle.schemaVersion)}.` };
  }
  for (const tableName of Object.keys(bundle.tables)) {
    if (EXCLUDED_SET.has(tableName)) {
      return {
        ok: false,
        reason: `Backup bundle contains forbidden auth table "${tableName}". Auth tables are never backed up or restored.`,
      };
    }
    if (!/^sektor_[a-z0-9_]+$/.test(tableName)) {
      return {
        ok: false,
        reason: `Backup bundle contains unexpected table "${tableName}".`,
      };
    }
  }
  return { ok: true, bundle };
}
