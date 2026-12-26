import type { UpgradePreflight } from "@sektor/core";
import { AlertTriangle, CheckCircle2, CircleHelp, ExternalLink, ListChecks, Terminal } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../lib/api";
import { Button, CopyButton, cx } from "../ui/kit";

const UPSTREAM = "16JoeTheCoder/Sektor";

/** Copyable block with the terminal it belongs in. */
function Command({ where, code }: { where: string; code: string }) {
  return (
    <div className="grid gap-1">
      <p className="text-2xs text-dim">{where}</p>
      <div className="well flex items-start gap-2 px-3 py-2">
        <Terminal size={14} className="mt-0.5 shrink-0 text-dim" aria-hidden />
        <pre className="num min-w-0 flex-1 overflow-x-auto text-xs leading-5 whitespace-pre text-ink">{code}</pre>
        <CopyButton text={code} label="Copy" />
      </div>
    </div>
  );
}

const Ext = ({ href, children }: { href: string; children: string }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-accent underline underline-offset-2">{children}<ExternalLink size={11} aria-hidden /></a>
);

/** Preflight checks plus the full GitHub and CLI walkthroughs for a core upgrade. */
export function UpgradeGuide({ targetVersion, open = false }: { targetVersion: string; open?: boolean }) {
  const [result, setResult] = useState<UpgradePreflight | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tag = `v${targetVersion}`;
  const check = async () => {
    setBusy(true);
    setError(null);
    try { setResult(await api("POST /api/versions/github/check", { body: { targetVersion } })); } catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  const cli = `# once: point a remote at the Sektor source
git remote add sektor-upstream https://github.com/${UPSTREAM}.git
git fetch sektor-upstream --tags

# take the new boundary file, then only the core paths it lists
git checkout ${tag} -- sektor.core-files.json
git checkout ${tag} -- $(node -p "require('./sektor.core-files.json').corePaths.map(p => p.replace('/**', '')).join(' ')")

# build, deploy, keep the change
corepack pnpm install
corepack pnpm -r build
corepack pnpm --filter @sektor/app exec wrangler deploy
git add -A && git commit -m "chore: upgrade Sektor core to ${tag}" && git push`;

  return (
    <div className="grid gap-3" data-testid="upgrade-guide">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[0.8125rem] font-semibold text-ink">Before you upgrade</p>
        <Button size="sm" icon={ListChecks} busy={busy} onClick={() => void check()} testId="upgrade-check">Check GitHub setup</Button>
      </div>
      {error && <p role="alert" className="text-xs text-bad">{error}</p>}
      {result && (
        <ul className="grid gap-1.5" data-testid="upgrade-checks">
          {result.checks.map((c) => (
            <li key={c.id} className={cx("grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-0.5 rounded-lg border p-2.5 text-xs", c.ok === false ? "border-bad/45" : c.ok ? "border-ok/30" : "border-line")}>
              {c.ok === true ? <CheckCircle2 size={15} className="mt-px text-ok" aria-hidden /> : c.ok === false ? <AlertTriangle size={15} className="mt-px text-bad" aria-hidden /> : <CircleHelp size={15} className="mt-px text-dim" aria-hidden />}
              <span className="font-semibold text-ink">{c.label}<span className="sr-only">{c.ok === true ? ": passed" : c.ok === false ? ": failed" : ": not checked"}</span></span>
              <span className="col-start-2 text-soft">{c.detail}</span>
              {c.fix && c.ok !== true && <span className="col-start-2 text-ink">Fix: {c.fix}</span>}
            </li>
          ))}
          <li className={cx("rounded-lg px-2.5 py-2 text-xs font-semibold", result.ready ? "text-ok" : "text-bad")}>{result.ready ? "Ready: Start Upgrade will dispatch the workflow." : "Not ready yet: fix the red rows, then check again."}</li>
        </ul>
      )}

      <details className="rounded-xl border border-line bg-card p-3.5" open={open}>
        <summary className="cursor-pointer text-[0.8125rem] font-semibold text-ink">Set up one-click upgrades (about 10 minutes, once)</summary>
        <ol className="mt-3 grid list-decimal gap-3 pl-5 text-xs leading-5 text-soft">
          <li><span className="font-semibold text-ink">Pick the repository you deploy from.</span> It is the one your Cloudflare Worker is built from, in <code className="num">owner/repo</code> form. Deploying straight from <code className="num">{UPSTREAM}</code>? Then you don't need this: merge or pull <code className="num">main</code> and redeploy.</li>
          <li><span className="font-semibold text-ink">Add the upgrade workflow to it.</span> Copy <Ext href={`https://github.com/${UPSTREAM}/blob/main/.github/workflows/sektor-upgrade.yml`}>sektor-upgrade.yml</Ext> to <code className="num">.github/workflows/sektor-upgrade.yml</code> in your repository and commit it to the default branch. GitHub only runs workflows that exist on the default branch, and a missing file makes the dispatch fail with 404.</li>
          <li><span className="font-semibold text-ink">Add two repository secrets</span> under Settings → Secrets and variables → Actions:
            <span className="mt-1 block"><code className="num">CLOUDFLARE_API_TOKEN</code>: in Cloudflare, My Profile → API Tokens → Create Token → the "Edit Cloudflare Workers" template, limited to your account.</span>
            <span className="block"><code className="num">CLOUDFLARE_ACCOUNT_ID</code>: shown on the Workers & Pages overview page.</span>
            <span className="block">Optional variable <code className="num">SEKTOR_SITE_URL</code> (your site's address) turns on the health check after deploy.</span></li>
          <li><span className="font-semibold text-ink">Create a GitHub token.</span> Open <Ext href="https://github.com/settings/personal-access-tokens/new">fine-grained tokens</Ext>, choose "Only select repositories" and pick your repository, then set Actions: Read and write, Contents: Read and write, and Secrets: Read-only (lets the check confirm your secrets). Metadata: Read is added for you. A classic token works too with the <code className="num">repo</code> and <code className="num">workflow</code> scopes. A token without your repository is the usual cause of a 404.</li>
          <li><span className="font-semibold text-ink">Save it here.</span> In Settings → Versions & GitHub, enter the repository and paste the token, then Save. Come back, press Check GitHub setup, and when every row is green press Start Upgrade.</li>
          <li><span className="font-semibold text-ink">Wait for the release.</span> The workflow fetches the <code className="num">{tag}</code> tag from <code className="num">{UPSTREAM}</code>; until that GitHub Release exists, use the manual path.</li>
        </ol>
      </details>

      <details className="rounded-xl border border-line bg-card p-3.5">
        <summary className="cursor-pointer text-[0.8125rem] font-semibold text-ink">Upgrade by hand instead</summary>
        <div className="mt-3 grid gap-3 text-xs leading-5 text-soft">
          <p>Same result, run from your machine. Your pages, schema, styles and custom Sectors stay as they are, because only core paths are replaced.</p>
          <Command where="Ubuntu/WSL, macOS or VS Code terminal (bash), at your site repository's root folder" code={cli} />
          <p>The first deploy also needs <code className="num">corepack pnpm --filter @sektor/app exec wrangler login</code> in the same terminal. If something looks wrong afterwards, Settings → Versions can restore the pre-upgrade R2 backup.</p>
        </div>
      </details>
    </div>
  );
}
