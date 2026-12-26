import type { RepoConfigStatus } from "@sektor/core";
import { GitBranch, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { toast } from "../../lib/dialog";
import { Badge, Panel } from "../../ui/kit";

/** Repo access for agents: commits go to a branch with a PR unless the owner opts into direct main commits. */
export function GithubFlags() {
  const { isOwner } = useAdmin();
  const [config, setConfig] = useState<RepoConfigStatus | null>(null);
  useEffect(() => { api("GET /api/repo/config").then(setConfig, () => setConfig(null)); }, []);
  if (!config) return null;
  const set = async (patch: Partial<Pick<RepoConfigStatus, "allowDirectMainCommit" | "allowCorePathEdits">>) => {
    try { setConfig(await api("PUT /api/repo/config", { body: patch })); toast("Saved.", "ok"); } catch (e) { toast(errorMessage(e), "warn"); }
  };
  return (
    <Panel title="Agent repo access" note={<Badge tone={config.githubConfigured ? "ok" : "plain"} icon={GitBranch}>{config.githubConfigured ? config.githubRepo : config.mock ? "Mock repo" : "GitHub not set"}</Badge>}>
      <div className="grid gap-3" data-testid="github-flags">
        <label className="flex items-start justify-between gap-4">
          <span><span className="block text-sm font-medium">Allow direct commits to {config.defaultBranch}</span><span className="text-xs text-soft">Off: every agent commit opens a branch and pull request.</span></span>
          <input type="checkbox" role="switch" className="switch mt-1" disabled={!isOwner} checked={config.allowDirectMainCommit} onChange={(e) => void set({ allowDirectMainCommit: e.target.checked })} />
        </label>
        <label className="flex items-start justify-between gap-4">
          <span><span className="flex items-center gap-1.5 text-sm font-medium"><ShieldAlert size={14} className="text-warn" aria-hidden />Allow edits to core paths</span><span className="text-xs text-soft">Core files are replaced on upgrade; keep this off unless you maintain a fork.</span></span>
          <input type="checkbox" role="switch" className="switch mt-1" disabled={!isOwner} checked={config.allowCorePathEdits} onChange={(e) => void set({ allowCorePathEdits: e.target.checked })} />
        </label>
        {!isOwner && <p className="text-xs text-dim">Only the owner can change these.</p>}
      </div>
    </Panel>
  );
}
