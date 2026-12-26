import type { UpgradeJobStatus, UpgradeJobStep } from "@sektor/core";
import {
  AlertTriangle,
  ArrowUpCircle,
  CheckCircle2,
  Circle,
  ExternalLink,
  HardDrive,
  LoaderCircle,
  Settings,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { toast } from "../lib/dialog";
import { navigate } from "../lib/router";
import { Badge, Button, CopyButton, cx, SlideOver } from "../ui/kit";
import { UpgradeGuide } from "./UpgradeGuide";

interface StepRow {
  id: string;
  title: string;
  detail: string;
}

const STEPS: StepRow[] = [
  { id: "backup", title: "Snapshot D1 to R2", detail: "Create an atomic pre-upgrade restore point in R2." },
  { id: "compat", title: "Compat check", detail: "Verify installed Sectors against target Sektor version." },
  { id: "dispatch", title: "GitHub Actions dispatch", detail: "Trigger core upgrade workflow without touching site-owned files." },
  { id: "verify", title: "Health verify", detail: "Confirm deployment status or provide manual upgrade receipt." },
];

function stepState(stepIndex: number, status: UpgradeJobStep | null, failedStep?: string): "wait" | "run" | "done" | "warn" | "fail" {
  if (!status) return "wait";
  switch (status) {
    case "backing_up":
      return stepIndex === 0 ? "run" : "wait";
    case "checking_compat":
      return stepIndex < 1 ? "done" : stepIndex === 1 ? "run" : "wait";
    case "dispatching":
      return stepIndex < 2 ? "done" : stepIndex === 2 ? "run" : "wait";
    case "completed":
      return "done";
    case "manual_required":
      return stepIndex < 2 ? "done" : stepIndex === 2 ? "warn" : "wait";
    case "failed": {
      const at = Math.max(0, STEPS.findIndex((step) => step.id === (failedStep ?? "dispatch")));
      return stepIndex < at ? "done" : stepIndex === at ? "fail" : "wait";
    }
    default:
      return "wait";
  }
}

const TERMINAL: UpgradeJobStep[] = ["completed", "manual_required", "failed"];

export function UpgradeDrawer({
  currentVersion,
  targetVersion,
  autoBackup,
  onClose,
  onFinished,
}: {
  currentVersion: string;
  targetVersion: string;
  autoBackup: boolean;
  onClose: () => void;
  onFinished?: () => void;
}) {
  const [job, setJob] = useState<UpgradeJobStatus | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [skipBackup, setSkipBackup] = useState(!autoBackup);
  const timerRef = useRef<number | null>(null);

  const stopPolling = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const pollJob = useCallback(
    (jobId: string) => {
      stopPolling();
      timerRef.current = window.setInterval(() => {
        api("GET /api/versions/jobs/:id", { params: { id: jobId } })
          .then((next) => {
            setJob(next);
            if (TERMINAL.includes(next.status)) {
              stopPolling();
              onFinished?.();
            }
          })
          .catch(() => {
            // Keep polling on transient network blips.
          });
      }, 2000);
    },
    [stopPolling, onFinished],
  );

  const startUpgrade = async () => {
    setStarting(true);
    setError(null);
    try {
      const created = await api("POST /api/versions/upgrade", {
        body: { targetVersion, skipBackup },
      });
      setJob(created);
      if (TERMINAL.includes(created.status)) {
        onFinished?.();
      } else {
        pollJob(created.id);
      }
    } catch (cause) {
      const msg = errorMessage(cause);
      setError(msg);
      toast(msg, "warn");
    } finally {
      setStarting(false);
    }
  };

  const inProgress = Boolean(job && !TERMINAL.includes(job.status));

  return (
    <SlideOver
      title={`Upgrade to Sektor v${targetVersion}`}
      onClose={() => {
        stopPolling();
        onClose();
      }}
      width="32rem"
      testId="upgrade-drawer"
      footer={
        <>
          <Button onClick={() => { stopPolling(); onClose(); }}>
            {job ? "Close" : "Cancel"}
          </Button>
          {!job && (
            <Button
              variant="primary"
              icon={ArrowUpCircle}
              busy={starting}
              testId="upgrade-start-btn"
              onClick={() => void startUpgrade()}
            >
              Start Upgrade
            </Button>
          )}
          {job?.status === "failed" && (
            <Button variant="primary" icon={ArrowUpCircle} busy={starting} onClick={() => void startUpgrade()}>
              Retry Upgrade
            </Button>
          )}
        </>
      }
    >
      <div className="grid gap-5">
        <div className="rounded-xl border border-line bg-well p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs text-dim">Version transition</p>
              <p className="num mt-0.5 text-base font-semibold text-ink">
                v{currentVersion} → v{targetVersion}
              </p>
            </div>
            <Badge tone="info">Core files only</Badge>
          </div>
          <p className="mt-2 text-xs leading-5 text-soft">
            Site-owned pages, components, schema, and custom Sectors remain untouched during core upgrades.
          </p>
        </div>

        {!job && (
          <label className="flex items-center justify-between gap-3 rounded-xl border border-line bg-card p-3.5">
            <span>
              <span className="block text-[0.8125rem] font-medium text-ink">Create R2 backup before upgrade</span>
              <span className="block text-xs text-dim">Recommended atomic restore point before updating core files.</span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={!skipBackup}
              onChange={(e) => setSkipBackup(!e.target.checked)}
            />
          </label>
        )}

        {/* 4-Step Live Tracker */}
        <ol className="grid gap-2.5" aria-label="Upgrade progress" aria-live="polite">
          {STEPS.map((step, index) => {
            const state = stepState(index, job?.status ?? null, job?.failedStep);
            return (
              <li
                key={step.id}
                className={cx(
                  "flex items-start gap-3 rounded-xl border p-3.5 transition-colors",
                  state === "run"
                    ? "border-accent bg-raised"
                    : state === "done"
                      ? "border-ok/35 bg-card"
                      : state === "warn"
                        ? "border-warn/45 bg-card"
                        : state === "fail"
                          ? "border-bad/45 bg-card"
                          : "border-line bg-well/60",
                )}
              >
                <span className="mt-0.5 shrink-0" aria-hidden>
                  {state === "done" && <CheckCircle2 size={17} className="text-ok" />}
                  {state === "run" && <LoaderCircle size={17} className="animate-spin text-accent" />}
                  {state === "warn" && <AlertTriangle size={17} className="text-warn" />}
                  {state === "fail" && <AlertTriangle size={17} className="text-bad" />}
                  {state === "wait" && <Circle size={17} className="text-dim" />}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[0.8125rem] font-semibold text-ink">{step.title}</p>
                  <p className="mt-0.5 text-xs text-soft">{step.detail}</p>
                </div>
              </li>
            );
          })}
        </ol>

        {error && (
          <div role="alert" className="rounded-xl border border-bad/45 p-3.5 text-xs text-bad" style={{ background: "var(--adm-danger-soft)" }}>
            {error}
          </div>
        )}

        {inProgress && job && (
          <div className="rounded-xl border border-line bg-raised p-3.5 text-xs text-soft" role="status">
            {job.message}
          </div>
        )}

        {job?.status === "manual_required" && (
          <div
            data-testid="upgrade-manual-required"
            className="grid gap-3 rounded-xl border border-warn/45 p-4"
            style={{ background: "var(--adm-warning-soft)" }}
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warn" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[0.8125rem] font-semibold text-ink">GitHub Actions not configured — manual CLI step ready</p>
                <p className="mt-1 text-xs leading-5 text-soft">{job.message}</p>
              </div>
            </div>

            {job.backupId && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-card px-3 py-2 text-xs">
                <span className="inline-flex items-center gap-1.5 text-soft">
                  <HardDrive size={14} className="text-ok" aria-hidden />
                  R2 Backup Receipt
                </span>
                <code className="num font-semibold text-ink" data-testid="upgrade-backup-receipt">{job.backupId}</code>
              </div>
            )}

            {job.manualCommand && (
              <div className="grid gap-1.5">
                <p className="text-2xs font-semibold text-dim uppercase">1-Line Upgrade CLI</p>
                <div className="well flex items-center gap-2 px-3 py-2">
                  <Terminal size={14} className="shrink-0 text-dim" aria-hidden />
                  <code className="num min-w-0 flex-1 overflow-x-auto text-xs whitespace-nowrap text-ink">
                    {job.manualCommand}
                  </code>
                  <CopyButton text={job.manualCommand} label="Copy" />
                </div>
              </div>
            )}

            <div className="pt-1">
              <Button
                size="sm"
                variant="plain"
                icon={Settings}
                onClick={() => {
                  onClose();
                  void navigate("/admin/settings/versions");
                }}
              >
                Configure GitHub Actions in Settings → Versions
              </Button>
            </div>
          </div>
        )}

        {job?.status === "completed" && (
          <div
            data-testid="upgrade-completed"
            className="grid gap-3 rounded-xl border border-ok/40 p-4"
            style={{ background: "var(--adm-success-soft)" }}
          >
            <div className="flex items-start gap-2.5">
              <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-ok" aria-hidden />
              <div>
                <p className="text-[0.8125rem] font-semibold text-ink">Upgrade workflow dispatched</p>
                <p className="mt-1 text-xs text-soft">{job.message}</p>
              </div>
            </div>
            {job.backupId && (
              <p className="num text-xs text-soft">
                Safety Backup ID: <span className="text-ink">{job.backupId}</span>
              </p>
            )}
            {job.workflowRunUrl && (
              <a
                href={job.workflowRunUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="btn btn-plain btn-sm justify-self-start"
              >
                <ExternalLink size={14} aria-hidden />
                View GitHub Actions Run
              </a>
            )}
          </div>
        )}

        {job?.status === "failed" && (
          <div
            className="rounded-xl border border-bad/45 p-4 text-xs"
            style={{ background: "var(--adm-danger-soft)" }}
          >
            <p className="font-semibold text-bad">Upgrade failed</p>
            <p className="mt-1 text-soft">{job.message}</p>
          </div>
        )}

        {(!job || job.status === "failed" || job.status === "manual_required") && (
          <UpgradeGuide targetVersion={targetVersion} open={job?.status === "failed" || job?.status === "manual_required"} />
        )}
      </div>
    </SlideOver>
  );
}
