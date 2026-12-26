import type { ConnectionMode, DirectUpgradeJob } from "@sektor/core";
import { Cloud, GitBranch, Rocket, Terminal } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../lib/api";
import { useAdmin } from "../lib/context";
import { confirmDialog, toast } from "../lib/dialog";
import { useApi } from "../lib/use-api";
import { Badge, Button, Field, Modal, Panel, Segmented } from "../ui/kit";

const MODES: { value: ConnectionMode; label: string; detail: string }[] = [
  { value: "standalone", label: "Standalone", detail: "No GitHub. Upgrades run from the CLI, or directly through Cloudflare (experimental). Code changes go to Next Pass for a coding agent." },
  { value: "cli", label: "CLI", detail: "You upgrade from a terminal with the Sektor CLI. No repository is connected to the admin." },
  { value: "github", label: "GitHub", detail: "The agent can read and commit code, and upgrades run as a GitHub workflow." },
];

/** Settings → Versions: how this site connects for code and upgrades, and the experimental direct upgrade. */
export function ConnectionPanel({ latest }: { latest: string | null }) {
  const { isOwner } = useAdmin();
  const conn = useApi("GET /api/versions/connection");
  const [job, setJob] = useState<DirectUpgradeJob | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<((ok: boolean) => void) | null>(null);
  const [password, setPassword] = useState("");
  if (!conn.data) return null;
  const mode = MODES.find((m) => m.value === conn.data!.mode) ?? MODES[0]!;
  const save = async (body: { mode: ConnectionMode; experimentalDirect?: boolean }) => {
    try { await api("PUT /api/versions/connection", { body }); await conn.reload(); toast("Saved."); } catch (e) { toast(errorMessage(e), "warn"); }
  };
  /** Each request runs one short step, so every request stays inside the Workers Free limits. */
  const run = async (start: DirectUpgradeJob, promote = false) => {
    let current = start;
    setBusy(true);
    try {
      for (let i = 0; i < 400; i++) {
        current = await api("POST /api/versions/upgrade/step", { body: { jobId: current.id, promote: promote && current.step === "awaiting_promote" } });
        setJob(current);
        if (["awaiting_promote", "done", "failed", "rolled_back"].includes(current.step)) break;
        if (current.step === "probe" || current.step === "verify_live") await new Promise((r) => setTimeout(r, 2000));
      }
    } catch (e) { toast(errorMessage(e), "warn"); } finally { setBusy(false); }
  };
  /** Starting and promoting need the owner's password from the last 5 minutes. */
  const confirmPassword = () => new Promise<boolean>((resolve) => { setPassword(""); setAsking(() => resolve); });
  const answer = async (ok: boolean) => {
    const resolve = asking;
    if (!resolve) return;
    if (ok) {
      try { await api("POST /api/auth/reauth", { body: { password } }); } catch (e) { toast(errorMessage(e), "warn"); return; }
    }
    setAsking(null);
    resolve(ok);
  };
  const start = async () => {
    if (!latest) return;
    if (!(await confirmPassword())) return;
    if (!(await confirmDialog({ title: `Upgrade directly to v${latest}?`, body: "Sektor backs up your content, uploads the signed release to Cloudflare as a new version and tests it. Nothing goes live until you press Promote.", confirmLabel: "Start" }))) return;
    try { const made = await api("POST /api/versions/upgrade/direct", { body: { targetVersion: latest } }); setJob(made); await run(made); } catch (e) { toast(errorMessage(e), "warn"); }
  };
  return (
    <>
    {asking && (
      <Modal title="Confirm your password" description="Starting or promoting a direct upgrade changes the live Worker." onClose={() => void answer(false)} width="26rem"
        footer={<><Button onClick={() => void answer(false)}>Cancel</Button><Button variant="primary" type="submit" form="reauth-form" disabled={!password}>Confirm</Button></>}>
        <form id="reauth-form" onSubmit={(e) => { e.preventDefault(); void answer(true); }}>
          <Field label="Password" id="reauth-password"><input id="reauth-password" type="password" className="input" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        </form>
      </Modal>
    )}
    <Panel title="Connection" testId="connection-panel" note={<Badge tone="plain" icon={mode.value === "github" ? GitBranch : mode.value === "cli" ? Terminal : Cloud}>{mode.label}</Badge>}>
      <p className="text-sm text-soft">{mode.detail}</p>
      {isOwner && <div className="mt-3"><Segmented label="Connection mode" value={mode.value} onChange={(value) => void save({ mode: value })} options={MODES.map((m) => ({ value: m.value, label: m.label }))} /></div>}
      {isOwner && mode.value !== "github" && (
        <div className="mt-4 grid gap-2 border-t border-line pt-4">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-accent" checked={conn.data.experimentalDirect} onChange={(e) => void save({ mode: mode.value, experimentalDirect: e.target.checked })} />Direct upgrade through Cloudflare <Badge tone="warn">Experimental</Badge></label>
          {conn.data.experimentalDirect && (
            <>
              {!conn.data.cfConfigured && <p className="text-xs text-warn">Save a Cloudflare account id, Worker name and API token below first.</p>}
              {conn.data.customCode && <p className="text-xs text-warn">This site has its own code Sectors, so a direct upgrade would remove them. Use the CLI.</p>}
              {job ? (
                <div className="well grid gap-2 px-3 py-2.5" role="status" data-testid="direct-upgrade-job">
                  <p className="text-sm"><span className="num text-dim">v{job.fromVersion} → v{job.targetVersion}</span> · {job.message}</p>
                  <progress className="w-full" max={job.progress.total} value={job.progress.done} aria-label="Upgrade progress" />
                  {job.step === "awaiting_promote" && <Button variant="primary" icon={Rocket} busy={busy} className="justify-self-start" onClick={() => void (async () => { if (await confirmPassword()) await run(job, true); })()}>Promote to live</Button>}
                </div>
              ) : (
                <Button icon={Rocket} busy={busy} disabled={!latest || !conn.data.cfConfigured || conn.data.customCode === true} className="justify-self-start" onClick={() => void start()}>{latest ? `Upgrade directly to v${latest}` : "No newer release"}</Button>
              )}
            </>
          )}
        </div>
      )}
    </Panel>
    </>
  );
}
