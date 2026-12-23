import type { BackupRecord, RevertResult } from "@sektor/core";
import { AlertTriangle, CheckCircle2, History, ShieldCheck, Terminal } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../lib/api";
import { toast } from "../lib/dialog";
import { formatBytes, formatDate, plural } from "../lib/format";
import { Badge, Button, CopyButton, Modal } from "../ui/kit";

export function RevertModal({
  backup,
  cfConfigured,
  onClose,
  onReverted,
}: {
  backup: BackupRecord;
  cfConfigured: boolean;
  onClose: () => void;
  onReverted: () => void;
}) {
  const [rollbackWorker, setRollbackWorker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RevertResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runRevert = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api("POST /api/versions/revert", {
        body: { backupId: backup.id, rollbackWorker: cfConfigured ? rollbackWorker : false },
      });
      setResult(res);
      toast(`Restored snapshot ${backup.id}.`);
      onReverted();
    } catch (cause) {
      const msg = errorMessage(cause);
      setError(msg);
      toast(msg, "warn");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={result ? "Restore Complete" : `Revert to Backup ${backup.id.slice(0, 12)}`}
      description={
        result
          ? "Content and Sector tables were restored atomically."
          : `Taken on Sektor v${backup.appVersion} (${formatDate(backup.createdAt)} · ${formatBytes(backup.bytes)})`
      }
      onClose={onClose}
      width="34rem"
      testId="revert-modal"
      footer={
        result ? (
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={busy}>Cancel</Button>
            <Button variant="danger" icon={History} busy={busy} testId="revert-confirm-btn" onClick={() => void runRevert()}>
              Revert Atomically
            </Button>
          </>
        )
      }
    >
      {!result ? (
        <div className="grid gap-4">
          <div
            className="flex items-start gap-3 rounded-xl border border-warn/45 p-3.5 text-[0.8125rem]"
            style={{ background: "var(--adm-warning-soft)" }}
          >
            <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warn" aria-hidden />
            <div className="grid gap-1.5">
              <p className="font-semibold text-ink">Atomic content &amp; Sector restore</p>
              <p className="text-xs leading-5 text-soft">
                All content, page drafts, blog posts, facts, site theme, and Sector records will be replaced atomically via D1 batch.
              </p>
            </div>
          </div>

          <div className="grid gap-2.5 rounded-xl border border-line bg-well p-3.5 text-xs">
            <div className="flex items-start gap-2.5">
              <ShieldCheck size={16} className="mt-0.5 shrink-0 text-ok" aria-hidden />
              <p className="text-soft">
                <strong className="font-semibold text-ink">Users &amp; sessions stay signed in:</strong>{" "}
                <code className="num text-ink">sektor_users</code>, <code className="num text-ink">sektor_sessions</code>, and{" "}
                <code className="num text-ink">sektor_api_tokens</code> are excluded from backup &amp; revert.
              </p>
            </div>
            <div className="flex items-start gap-2.5 border-t border-line pt-2.5">
              <History size={16} className="mt-0.5 shrink-0 text-accent" aria-hidden />
              <p className="text-soft">
                <strong className="font-semibold text-ink">Automatic pre-revert safety backup:</strong>{" "}
                Sektor snapshots your current database to R2 first so this revert itself is reversible.
              </p>
            </div>
          </div>

          {cfConfigured && (
            <label className="flex items-center justify-between gap-3 rounded-xl border border-line bg-card p-3.5">
              <span>
                <span className="block text-[0.8125rem] font-medium text-ink">Also roll back Cloudflare Worker deployment</span>
                <span className="block text-xs text-dim">Triggers Cloudflare Worker deployment rollback alongside D1 restore.</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                checked={rollbackWorker}
                onChange={(e) => setRollbackWorker(e.target.checked)}
              />
            </label>
          )}

          {error && (
            <p role="alert" className="rounded-lg border border-bad/45 p-3 text-xs text-bad" style={{ background: "var(--adm-danger-soft)" }}>
              {error}
            </p>
          )}
        </div>
      ) : (
        <div className="grid gap-4" data-testid="revert-result">
          <div
            className="flex items-start gap-3 rounded-xl border border-ok/40 p-3.5"
            style={{ background: "var(--adm-success-soft)" }}
          >
            <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-ok" aria-hidden />
            <div className="text-xs">
              <p className="font-semibold text-ink">Restored backup {result.restoredBackupId}</p>
              <p className="mt-0.5 text-soft">
                Pre-revert safety snapshot saved as <code className="num text-ink">{result.preRevertBackupId}</code>.
              </p>
            </div>
          </div>

          <div>
            <p className="mb-2 text-xs font-semibold text-dim">Restored table row counts</p>
            <div className="grid max-h-48 gap-1.5 overflow-y-auto rounded-xl border border-line bg-well p-3 text-xs sm:grid-cols-2">
              {Object.entries(result.restoredTables).map(([table, count]) => (
                <div key={table} className="flex items-center justify-between gap-2 rounded-md bg-card px-2.5 py-1.5">
                  <span className="num truncate text-soft">{table}</span>
                  <Badge tone="plain">{plural(count, "row")}</Badge>
                </div>
              ))}
            </div>
          </div>

          {result.rollbackCommand && (
            <div className="grid gap-1.5">
              <p className="text-xs font-semibold text-dim">Optional Worker code rollback CLI</p>
              <div className="well flex items-center gap-2 px-3 py-2">
                <Terminal size={14} className="shrink-0 text-dim" aria-hidden />
                <code className="num min-w-0 flex-1 overflow-x-auto text-xs whitespace-nowrap text-ink">
                  {result.rollbackCommand}
                </code>
                <CopyButton text={result.rollbackCommand} label="Copy" />
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
