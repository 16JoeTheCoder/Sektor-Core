import type { BackupRecord, ReleaseChannel, VersionsStatus } from "@sektor/core";
import {
  ArrowUpCircle,
  CheckCircle2,
  ChevronDown,
  Cloud,
  Cpu,
  Download,
  GitBranch,
  HardDrive,
  History,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { GithubFlags } from "../modules/settings/GithubFlags";
import { api, errorMessage, isCode } from "../lib/api";
import { useAdmin } from "../lib/context";
import { toast } from "../lib/dialog";
import { formatBytes, formatDate, formatNumber, plural, timeAgo } from "../lib/format";
import { Badge, Button, cx, Empty, ErrorState, Field, Panel, Segmented, Skeleton } from "../ui/kit";
import { RevertModal } from "./RevertModal";
import { UpgradeDrawer } from "./UpgradeDrawer";
import { ConnectionPanel } from "./ConnectionPanel";

export default function VersionsPanel() {
  const { isOwner, reloadModules, reloadSectors, reloadStatus } = useAdmin();
  const [status, setStatus] = useState<VersionsStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  // Interactive overlays
  const [upgradeTarget, setUpgradeTarget] = useState<string | null>(null);
  const [revertBackup, setRevertBackup] = useState<BackupRecord | null>(null);

  // GitHub Actions 2-field form
  const [githubRepo, setGithubRepo] = useState("");
  const [githubToken, setGithubToken] = useState("");

  // Collapsible Cloudflare Worker Rollback form
  const [cfOpen, setCfOpen] = useState(false);
  const [cfAccountId, setCfAccountId] = useState("");
  const [cfScriptName, setCfScriptName] = useState("");
  const [cfToken, setCfToken] = useState("");

  const fetchStatus = useCallback(async (force = false) => {
    setError(null);
    setForbidden(false);
    if (force) setChecking(true);
    try {
      const data = await api("GET /api/versions/status", force ? { query: { force: 1 } } : undefined);
      setStatus(data);
      setGithubRepo(data.config.githubRepo ?? "");
      setCfAccountId(data.config.cfAccountId ?? "");
      setCfScriptName(data.config.cfScriptName ?? "");
      if (force) toast("Checked release manifest.");
    } catch (cause) {
      if (isCode(cause, "FORBIDDEN")) setForbidden(true);
      else setError(errorMessage(cause));
    } finally {
      setLoading(false);
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void fetchStatus(false);
  }, [fetchStatus]);

  const updateConfig = async (patch: Parameters<typeof api<"PUT /api/versions/config">>[1]["body"], successMsg: string) => {
    if (!isOwner) return;
    setSavingConfig(true);
    try {
      const updated = await api("PUT /api/versions/config", { body: patch });
      setStatus((prev) => (prev ? { ...prev, channel: updated.channel, config: updated } : prev));
      toast(successMsg);
    } catch (cause) {
      toast(errorMessage(cause), "warn");
    } finally {
      setSavingConfig(false);
    }
  };

  const createBackup = async () => {
    if (!isOwner) return;
    setBackingUp(true);
    try {
      const record = await api("POST /api/versions/backups", { body: { trigger: "manual" } });
      setStatus((prev) => (prev ? { ...prev, backups: [record, ...prev.backups] } : prev));
      toast(`Backup created (${formatBytes(record.bytes)}).`);
    } catch (cause) {
      toast(errorMessage(cause), "warn");
    } finally {
      setBackingUp(false);
    }
  };

  const saveGithub = async (event: FormEvent) => {
    event.preventDefault();
    if (!isOwner) return;
    const body: { githubRepo: string; githubToken?: string } = { githubRepo: githubRepo.trim() };
    if (githubToken.trim()) body.githubToken = githubToken.trim();
    await updateConfig(body, "GitHub Actions updater config saved.");
    setGithubToken("");
  };

  const saveCloudflare = async (event: FormEvent) => {
    event.preventDefault();
    if (!isOwner) return;
    const body: { cfAccountId: string; cfScriptName: string; cfToken?: string } = {
      cfAccountId: cfAccountId.trim(),
      cfScriptName: cfScriptName.trim(),
    };
    if (cfToken.trim()) body.cfToken = cfToken.trim();
    await updateConfig(body, "Cloudflare Worker rollback config saved.");
    setCfToken("");
  };

  if (loading) return <Skeleton className="h-96" />;
  if (forbidden) {
    return (
      <Empty
        icon={KeyRound}
        title="Only owners can manage versions, backups, and upgrades"
        body="Ask a site owner to check for updates, download R2 backups, or revert content."
      />
    );
  }
  if (error || !status) return <ErrorState message={error ?? "Unable to load version status."} onRetry={() => void fetchStatus(false)} />;

  const { config } = status;

  return (
    <div className="grid gap-5" data-testid="versions-panel">
      <ConnectionPanel latest={status.updateAvailable ? status.latestVersion : null} />
      <GithubFlags />
      {/* Version + Workers Free PBKDF2 + Encryption Hardening Overview */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="card flex flex-col justify-between gap-4 p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-dim">Installed Version</p>
              <p className="num mt-1 text-3xl font-semibold tracking-tight text-ink">v{status.currentVersion}</p>
            </div>
            <Badge
              tone={status.updateAvailable ? "info" : "ok"}
              icon={status.updateAvailable ? ArrowUpCircle : CheckCircle2}
            >
              {status.updateAvailable ? `v${status.latestVersion} available` : "Up to date"}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <Button size="sm" icon={RefreshCw} busy={checking} testId="versions-check-now" onClick={() => void fetchStatus(true)}>
              Check now
            </Button>
            {isOwner && status.updateAvailable && (
              <Button
                size="sm"
                variant="primary"
                icon={ArrowUpCircle}
                testId="versions-upgrade-btn"
                onClick={() => setUpgradeTarget(status.latestVersion)}
              >
                Upgrade to v{status.latestVersion}
              </Button>
            )}
          </div>
        </div>

        {/* PBKDF2 Workers Free Timing */}
        <div className="card flex flex-col justify-between gap-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-dim">Workers Free PBKDF2</p>
            <Cpu size={16} className="text-accent" aria-hidden />
          </div>
          <div>
            <p className="num text-lg font-semibold text-ink" data-testid="pbkdf2-badge">
              {formatNumber(status.pbkdf2Iters)} iters · {status.lastHashMs !== null ? `${Math.round(status.lastHashMs)} ms` : "tuned"}
            </p>
            <p className="mt-1 text-xs leading-5 text-soft">
              Calibrated for Cloudflare Workers Free 10 ms CPU ceiling with transparent login down-rehash.
            </p>
          </div>
          <Badge tone="ok" icon={CheckCircle2}>Workers Free Safe</Badge>
        </div>

        {/* Encryption Hardening Status */}
        <div className="card flex flex-col justify-between gap-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-dim">Secret Encryption</p>
            {config.encryptionKeyHardened ? (
              <ShieldCheck size={16} className="text-ok" aria-hidden />
            ) : (
              <ShieldAlert size={16} className="text-warn" aria-hidden />
            )}
          </div>
          <div>
            <Badge
              tone={config.encryptionKeyHardened ? "ok" : "warn"}
              icon={config.encryptionKeyHardened ? ShieldCheck : ShieldAlert}
            >
              {config.encryptionKeyHardened ? "SEKTOR_ENCRYPTION_KEY hardened" : "Site-local key"}
            </Badge>
            <p className="mt-2 text-xs leading-5 text-soft">
              {config.encryptionKeyHardened
                ? "Updater tokens are encrypted with AES-GCM using your Wrangler SEKTOR_ENCRYPTION_KEY secret."
                : "Using an auto-generated site-local AES-GCM key in D1. Set SEKTOR_ENCRYPTION_KEY via wrangler secret for external key custody."}
            </p>
          </div>
        </div>
      </div>

      {/* Owner Controls: Channel + Auto-Backup */}
      {isOwner && (
        <div className="card flex flex-wrap items-center justify-between gap-4 p-4 sm:px-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-semibold text-soft">Release channel</span>
            <Segmented<ReleaseChannel>
              label="Release channel"
              value={status.channel}
              onChange={(channel) => void updateConfig({ channel }, `Switched release channel to ${channel}.`)}
              options={[
                { value: "stable", label: "Stable", testId: "channel-stable" },
                { value: "beta", label: "Beta", testId: "channel-beta" },
              ]}
            />
          </div>

          <label className="flex items-center gap-3 text-[0.8125rem] text-ink">
            <span>Auto-backup before upgrade</span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={config.autoBackup}
              disabled={savingConfig}
              onChange={(e) => void updateConfig({ autoBackup: e.target.checked }, "Auto-backup preference saved.")}
            />
          </label>
        </div>
      )}

      {/* R2 Backups (Owner-only management) */}
      {isOwner && (
        <Panel
          title="R2 Backups"
          note={<Badge tone="plain">{plural(status.backups.length, "snapshot")}</Badge>}
          testId="r2-backups-panel"
          action={
            <Button
              variant="primary"
              size="sm"
              icon={HardDrive}
              busy={backingUp}
              testId="backup-now-btn"
              onClick={() => void createBackup()}
            >
              Backup now
            </Button>
          }
        >
          {status.backups.length === 0 ? (
            <Empty
              icon={HardDrive}
              title="No R2 backups yet"
              body="Take a snapshot now to store a verifiable JSON restore point in your R2 bucket."
            >
              <Button variant="primary" icon={HardDrive} busy={backingUp} onClick={() => void createBackup()}>
                Create First Backup
              </Button>
            </Empty>
          ) : (
            <>
              {/* Desktop table */}
              <div className="hidden overflow-x-auto rounded-lg border border-line md:block">
                <table className="table min-w-[44rem]">
                  <thead>
                    <tr>
                      <th scope="col">Backup</th>
                      <th scope="col">Trigger</th>
                      <th scope="col">Version</th>
                      <th scope="col">SHA-256</th>
                      <th scope="col">Size</th>
                      <th scope="col">Created</th>
                      <th scope="col" className="text-right!">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {status.backups.map((b) => (
                      <tr key={b.id} data-testid={`backup-row-${b.id}`}>
                        <td className="num font-medium text-ink">{b.id}</td>
                        <td>
                          <Badge tone={b.trigger === "pre-upgrade" ? "info" : b.trigger === "pre-revert" ? "warn" : "plain"}>
                            {b.trigger}
                          </Badge>
                        </td>
                        <td className="num text-soft">v{b.appVersion}</td>
                        <td className="num text-xs text-dim" title={b.sha256}>{b.sha256.slice(0, 12)}</td>
                        <td className="num text-soft">{formatBytes(b.bytes)}</td>
                        <td className="whitespace-nowrap text-xs text-soft" title={b.createdAt}>{timeAgo(b.createdAt)}</td>
                        <td className="text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <a
                              href={`/api/versions/backups/${encodeURIComponent(b.id)}/download`}
                              download={`sektor-backup-${b.id}.json`}
                              className="btn btn-plain btn-sm"
                            >
                              <Download size={13} aria-hidden />
                              Download JSON
                            </a>
                            <Button
                              size="sm"
                              variant="danger"
                              icon={History}
                              testId={`revert-btn-${b.id}`}
                              onClick={() => setRevertBackup(b)}
                            >
                              Revert
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile stacked cards */}
              <div className="grid gap-3 md:hidden" data-testid="r2-backups-mobile-list">
                {status.backups.map((b) => (
                  <article
                    key={b.id}
                    data-testid={`backup-card-${b.id}`}
                    className="grid gap-3 rounded-xl border border-line bg-well p-3.5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="num break-all text-xs font-semibold text-ink">{b.id}</p>
                        <p className="mt-0.5 text-2xs text-dim" title={b.createdAt}>
                          {timeAgo(b.createdAt)} · v{b.appVersion}
                        </p>
                      </div>
                      <Badge tone={b.trigger === "pre-upgrade" ? "info" : b.trigger === "pre-revert" ? "warn" : "plain"}>
                        {b.trigger}
                      </Badge>
                    </div>
                    <dl className="grid grid-cols-2 gap-2 rounded-lg border border-line bg-card px-3 py-2 text-xs">
                      <div>
                        <dt className="text-2xs text-dim">Size</dt>
                        <dd className="num font-medium text-ink">{formatBytes(b.bytes)}</dd>
                      </div>
                      <div>
                        <dt className="text-2xs text-dim">SHA-256</dt>
                        <dd className="num truncate text-soft" title={b.sha256}>{b.sha256.slice(0, 12)}</dd>
                      </div>
                    </dl>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={`/api/versions/backups/${encodeURIComponent(b.id)}/download`}
                        download={`sektor-backup-${b.id}.json`}
                        className="btn btn-plain btn-sm flex-1"
                      >
                        <Download size={14} aria-hidden />
                        Download JSON
                      </a>
                      <Button
                        size="sm"
                        variant="danger"
                        icon={History}
                        className="flex-1"
                        testId={`revert-mobile-btn-${b.id}`}
                        onClick={() => setRevertBackup(b)}
                      >
                        Revert
                      </Button>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </Panel>
      )}

      {/* Release History */}
      <Panel title="Release History" note={<Badge tone="plain">{plural(status.releases.length, "release")}</Badge>}>
        <ul className="divide-y divide-line">
          {status.releases.map((rel) => {
            const isCurrent = rel.version === status.currentVersion;
            const isNewer = rel.version === status.latestVersion && status.updateAvailable;
            return (
              <li key={rel.version} className="py-3.5 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="num text-sm font-semibold text-ink">v{rel.version}</span>
                    {isCurrent && <Badge tone="ok">Current</Badge>}
                    {rel.channel === "beta" && <Badge tone="warn">Beta</Badge>}
                    {rel.breaking && <Badge tone="bad">Breaking</Badge>}
                    <span className="num text-xs text-dim">{formatDate(rel.releasedAt)}</span>
                  </div>
                  {isOwner && isNewer && (
                    <Button size="sm" variant="primary" icon={ArrowUpCircle} onClick={() => setUpgradeTarget(rel.version)}>
                      Upgrade
                    </Button>
                  )}
                </div>
                <ul className="mt-2 grid gap-1 text-[0.8125rem] text-soft">
                  {rel.notes.map((note, idx) => (
                    <li key={idx} className="flex items-start gap-2">
                      <span className="mt-2 size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />
                      <span>{note}</span>
                    </li>
                  ))}
                </ul>
              </li>
            );
          })}
        </ul>
      </Panel>

      {/* Owner-only Auto-Deploy Setup (2-field GitHub Actions + collapsible Cloudflare Rollback) */}
      {isOwner && (
        <div className="grid gap-4">
          <Panel
            title="GitHub Actions Auto-Upgrade"
            note={
              <Badge tone={config.githubConfigured ? "ok" : "plain"} icon={GitBranch}>
                {config.githubConfigured ? "Configured" : "Not configured"}
              </Badge>
            }
          >
            <form className="grid gap-4 sm:grid-cols-2" onSubmit={(e) => void saveGithub(e)}>
              <Field label="GitHub Repository" id="gh-repo" hint="Format: owner/repo (dispatches sektor-upgrade.yml)">
                <input
                  id="gh-repo"
                  type="text"
                  className="input num"
                  placeholder="your-org/your-site"
                  value={githubRepo}
                  onChange={(e) => setGithubRepo(e.target.value)}
                />
              </Field>
              <Field
                label="Personal Access Token"
                id="gh-token"
                hint="Stored encrypted with AES-GCM. Never echoed back."
              >
                <input
                  id="gh-token"
                  type="password"
                  autoComplete="new-password"
                  className="input num"
                  placeholder={config.githubConfigured ? "•••••••• Configured (leave blank to keep)" : "github_pat_..."}
                  value={githubToken}
                  onChange={(e) => setGithubToken(e.target.value)}
                />
              </Field>
              <div className="flex justify-end sm:col-span-2">
                <Button type="submit" variant="primary" busy={savingConfig} testId="save-github-config">
                  Save GitHub Setup
                </Button>
              </div>
            </form>
          </Panel>

          {/* Collapsible Cloudflare Worker Rollback */}
          <section className="card overflow-hidden">
            <button
              type="button"
              aria-expanded={cfOpen}
              onClick={() => setCfOpen((prev) => !prev)}
              className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left hover:bg-raised/60"
            >
              <span className="flex items-center gap-2.5">
                <Cloud size={17} className="text-accent" aria-hidden />
                <span className="font-display text-sm font-semibold text-ink">Cloudflare Worker Rollback (Optional)</span>
                <Badge tone={config.cfConfigured ? "ok" : "plain"}>
                  {config.cfConfigured ? "Configured" : "Optional"}
                </Badge>
              </span>
              <ChevronDown size={16} className={cx("text-dim transition-transform", cfOpen && "rotate-180")} aria-hidden />
            </button>
            {cfOpen && (
              <form className="grid gap-4 border-t border-line p-5 sm:grid-cols-3" onSubmit={(e) => void saveCloudflare(e)}>
                <Field label="Account ID" id="cf-account">
                  <input
                    id="cf-account"
                    type="text"
                    className="input num"
                    placeholder="32-char Cloudflare Account ID"
                    value={cfAccountId}
                    onChange={(e) => setCfAccountId(e.target.value)}
                  />
                </Field>
                <Field label="Script Name" id="cf-script">
                  <input
                    id="cf-script"
                    type="text"
                    className="input num"
                    placeholder="sektor"
                    value={cfScriptName}
                    onChange={(e) => setCfScriptName(e.target.value)}
                  />
                </Field>
                <Field label="API Token" id="cf-token">
                  <input
                    id="cf-token"
                    type="password"
                    autoComplete="new-password"
                    className="input num"
                    placeholder={config.cfConfigured ? "•••••••• Configured (leave blank to keep)" : "Workers Scripts:Edit token"}
                    value={cfToken}
                    onChange={(e) => setCfToken(e.target.value)}
                  />
                </Field>
                <div className="flex justify-end sm:col-span-3">
                  <Button type="submit" variant="primary" busy={savingConfig}>
                    Save Cloudflare Rollback
                  </Button>
                </div>
              </form>
            )}
          </section>
        </div>
      )}

      {upgradeTarget && (
        <UpgradeDrawer
          currentVersion={status.currentVersion}
          targetVersion={upgradeTarget}
          autoBackup={config.autoBackup}
          onClose={() => setUpgradeTarget(null)}
          onFinished={() => void fetchStatus(false)}
        />
      )}

      {revertBackup && (
        <RevertModal
          backup={revertBackup}
          cfConfigured={config.cfConfigured}
          onClose={() => setRevertBackup(null)}
          onReverted={() => {
            void fetchStatus(false);
            void reloadModules();
            void reloadSectors();
            reloadStatus();
          }}
        />
      )}
    </div>
  );
}
