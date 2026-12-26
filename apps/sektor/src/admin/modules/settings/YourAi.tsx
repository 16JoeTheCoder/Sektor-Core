import { Bot, KeyRound, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { confirmDialog, toast } from "../../lib/dialog";
import { timeAgo } from "../../lib/format";
import { useApi } from "../../lib/use-api";
import { Button, CopyButton, Empty, Field, IconButton, Panel, Skeleton } from "../../ui/kit";

/** Settings → Your AI: personal tokens so a person's own Claude, ChatGPT or coding agent can file into Next Pass. */
export default function YourAi() {
  const tokens = useApi("GET /api/me/tokens");
  const [name, setName] = useState("My AI");
  const [made, setMade] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const origin = typeof location === "undefined" ? "" : location.origin;
  const create = async () => {
    setBusy(true);
    try { const t = await api("POST /api/me/tokens", { body: { name, scopes: ["backlog:write", "kb:read"] } }); setMade(t.token); await tokens.reload(); } catch (e) { toast(errorMessage(e), "warn"); } finally { setBusy(false); }
  };
  const config = made ? JSON.stringify({ mcpServers: { sektor: { type: "http", url: `${origin}/mcp`, headers: { Authorization: `Bearer ${made}` } } } }, null, 2) : "";
  return (
    <div className="grid gap-4" data-testid="your-ai">
      <Panel title="Connect your own AI">
        <p className="text-sm text-soft">Work out a fix with your own Claude, ChatGPT or coding agent, then let it file the result into Next Pass for you. A personal token can read the site brief, search what you may read, and file or list Next Pass items. It cannot edit content and it stops working if your account is removed.</p>
        {made ? (
          <div className="mt-3 grid gap-2" role="status">
            <p className="flex items-center gap-2 text-sm font-semibold"><KeyRound size={15} className="text-warn" aria-hidden />Copy this now. It is shown once.</p>
            <pre className="well overflow-x-auto px-3 py-2 text-xs">{config}</pre>
            <div className="flex gap-2"><CopyButton text={config} label="Copy MCP config" /><Button size="sm" onClick={() => setMade(null)}>Done</Button></div>
          </div>
        ) : (
          <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <Field label="Name" id="tok-name"><input id="tok-name" className="input" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>Create token</Button>
          </form>
        )}
      </Panel>
      <Panel title="Your tokens">
        {!tokens.data ? <Skeleton className="h-16" /> : tokens.data.length === 0 ? <Empty icon={Bot} title="No tokens" body="You can hold up to five." /> : (
          <ul className="divide-y divide-line">{tokens.data.map((t) => (
            <li key={t.id} className="flex items-center gap-3 py-2.5"><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{t.name}</span><span className="num text-2xs text-dim">{t.prefix}… · {t.lastUsedAt ? `used ${timeAgo(t.lastUsedAt).toLowerCase()}` : "never used"}</span></span>
              <IconButton label={`Revoke ${t.name}`} icon={Trash2} onClick={() => void (async () => {
                if (!(await confirmDialog({ title: `Revoke ${t.name}?`, body: "The AI using it loses access at once.", confirmLabel: "Revoke", tone: "danger" }))) return;
                try { await api("DELETE /api/me/tokens/:id", { params: { id: t.id } }); await tokens.reload(); toast("Revoked."); } catch (e) { toast(errorMessage(e), "warn"); }
              })()} /></li>
          ))}</ul>
        )}
      </Panel>
    </div>
  );
}
