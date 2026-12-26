import { TOKEN_SCOPES, type ApiTokenCreated, type TokenScope } from "@sektor/core";
import { KeyRound, Plus, Trash2, TriangleAlert } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { confirmDialog, toast } from "../../lib/dialog";
import { timeAgo } from "../../lib/format";
import { useApi } from "../../lib/use-api";
import { Badge, Button, CopyButton, Empty, ErrorState, Field, IconButton, JsonView, Modal, Panel, Segmented, Skeleton } from "../../ui/kit";

const SCOPES: Record<TokenScope, { label: string; detail: string }> = {
  "mcp:tools:sektor": { label: "Agent tools", detail: "The five MCP tools" },
  "admin:write": { label: "Admin API", detail: "Every content route. Users and tokens stay off limits" },
  "repo:read": { label: "Repo read", detail: "Read the repo tree and files (secrets always blocked)" },
  "repo:write": { label: "Repo write", detail: "Commit through the guarded repo API" },
  "backlog:write": { label: "Next Pass", detail: "File and discuss items in the shared next-version backlog" },
  "kb:read": { label: "Knowledge search", detail: "Search what the site knows (organisation scope only)" },
};
type Client = "claude" | "antigravity" | "codex" | "opencode";
const json = (value: unknown) => JSON.stringify(value, null, 2);
const CLIENTS: Record<Client, { label: string; file: string; build: (url: string, token: string) => string }> = {
  claude: { label: "Claude Code", file: ".mcp.json", build: (url, token) => json({ mcpServers: { sektor: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }) },
  antigravity: { label: "Antigravity", file: "mcp_config.json", build: (url, token) => json({ mcpServers: { sektor: { serverUrl: url, headers: { Authorization: `Bearer ${token}` } } } }) },
  codex: { label: "Codex", file: "~/.codex/config.toml", build: (url, token) => `[mcp_servers.sektor]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }` },
  opencode: { label: "OpenCode", file: "opencode.json", build: (url, token) => json({ $schema: "https://opencode.ai/config.json", mcp: { sektor: { type: "remote", url, enabled: true, headers: { Authorization: `Bearer ${token}` } } } }) },
};

function Mint({ onClose, onCreated }: { onClose: () => void; onCreated: (token: ApiTokenCreated) => void }) {
  const id = useId();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<TokenScope[]>(["mcp:tools:sektor"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try { onCreated(await api("POST /api/tokens", { body: { name: name.trim(), scopes } })); } catch (cause) { setError(errorMessage(cause)); setBusy(false); }
  };
  return (
    <Modal title="Create a token" onClose={onClose} width="28rem" footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="mint" variant="primary" busy={busy} disabled={!name.trim() || scopes.length === 0}>Create token</Button></>}>
      <form id="mint" className="grid gap-5" onSubmit={(event) => void submit(event)}>
        <Field label="Name" id={id} error={error}><input id={id} name="token-name" className="input" autoFocus required maxLength={80} placeholder="Claude Code on my laptop" value={name} onChange={(event) => setName(event.target.value)} /></Field>
        <fieldset className="grid gap-2"><legend className="label mb-1.5">Access</legend>{TOKEN_SCOPES.map((scope) => <label key={scope} className="well flex items-center gap-3 px-3 py-2.5 has-checked:border-accent has-checked:bg-raised"><input type="checkbox" className="check" checked={scopes.includes(scope)} onChange={(event) => setScopes(event.target.checked ? [...scopes, scope] : scopes.filter((item) => item !== scope))} /><span><span className="block text-[0.8125rem] font-medium">{SCOPES[scope].label}</span><span className="text-xs text-soft">{SCOPES[scope].detail}</span></span></label>)}</fieldset>
      </form>
    </Modal>
  );
}

export default function Connect({ mcpUrl }: { mcpUrl: string }) {
  const { isOwner } = useAdmin();
  const tokens = useApi(isOwner ? "GET /api/tokens" : null);
  const [minting, setMinting] = useState(false);
  const [fresh, setFresh] = useState<ApiTokenCreated | null>(null);
  const [client, setClient] = useState<Client>("claude");
  const config = CLIENTS[client];
  const snippet = config.build(mcpUrl, fresh?.token ?? "YOUR_TOKEN");
  const revoke = async (id: string, name: string) => {
    if (!(await confirmDialog({ title: `Revoke ${name}?`, body: "Anything using this token stops working straight away.", confirmLabel: "Revoke token", tone: "danger" }))) return;
    try { await api("DELETE /api/tokens/:id", { params: { id } }); tokens.set((list) => list?.filter((token) => token.id !== id)); if (fresh?.id === id) setFresh(null); toast("Token revoked."); } catch (error) { toast(errorMessage(error), "warn"); }
  };
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Panel title="Tokens" action={isOwner ? <Button variant="primary" icon={Plus} onClick={() => setMinting(true)}>Create token</Button> : undefined}>
        {fresh && (
          <div className="mb-4 grid gap-2.5 rounded-lg border border-warn/45 p-4" style={{ background: "var(--adm-warning-soft)" }}><p className="flex items-center gap-2 text-[0.8125rem] font-medium"><TriangleAlert size={16} className="text-warn" aria-hidden />Copy this token now. It won't be shown again.</p><div className="well flex items-center gap-2 p-1.5 pl-3"><code data-testid="token-value" className="num min-w-0 flex-1 text-xs break-all">{fresh.token}</code><CopyButton text={fresh.token} /></div></div>
        )}
        {!isOwner ? <Empty icon={KeyRound} title="Only owners can manage tokens" /> : !tokens.data ? (tokens.error ? <ErrorState message={tokens.error.message} onRetry={() => void tokens.reload()} /> : <Skeleton className="h-32" />) : tokens.data.length === 0 ? <Empty icon={KeyRound} title="No tokens yet" body="Create one to connect your first agent." /> : (
          <ul className="divide-y divide-line">{tokens.data.map((token) => <li key={token.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-3"><div className="min-w-0 flex-1 basis-40"><p className="truncate font-medium">{token.name}</p><p className="num truncate text-xs text-dim">{token.prefix}…</p></div><span className="flex gap-1.5">{token.scopes.map((scope) => <Badge key={scope} tone={scope === "admin:write" ? "warn" : "plain"}>{SCOPES[scope].label}</Badge>)}</span><span className="text-xs text-soft">{token.lastUsedAt ? `Used ${timeAgo(token.lastUsedAt).toLowerCase()}` : "Never used"}</span><IconButton label={`Revoke ${token.name}`} icon={Trash2} onClick={() => void revoke(token.id, token.name)} /></li>)}</ul>
        )}
      </Panel>
      <Panel title="Connect a client">
        <div className="mb-3 overflow-x-auto"><Segmented label="Client" value={client} onChange={setClient} options={(Object.keys(CLIENTS) as Client[]).map((key) => ({ value: key, label: CLIENTS[key].label }))} /></div>
        <div className="mb-2 flex items-center justify-between gap-3"><p className="num truncate text-xs text-soft">{config.file}</p><CopyButton text={snippet} label="Copy config" /></div>
        <JsonView value={snippet} />
        {!fresh && <p className="mt-3 text-[0.8125rem] text-soft">Create a token and it fills in here. Keep this file out of version control.</p>}
      </Panel>
      {minting && <Mint onClose={() => setMinting(false)} onCreated={(token) => { const { token: _secret, ...info } = token; setFresh(token); tokens.set((list) => [info, ...(list ?? [])]); setMinting(false); }} />}
    </div>
  );
}
