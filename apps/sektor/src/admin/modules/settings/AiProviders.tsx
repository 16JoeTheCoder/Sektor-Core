import { LLM_PROVIDER_KINDS, LLM_PROVIDER_PRESETS, type LlmModelInfo, type LlmProfileInfo, type LlmProviderKind } from "@sektor/core";
import { Bot, Eye, EyeOff, KeyRound, Pencil, Plus, RefreshCw, Star, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { toast } from "../../lib/dialog";
import { Badge, Button, Empty, Field, Panel } from "../../ui/kit";

interface Draft { id: string | null; provider: LlmProviderKind; name: string; baseUrl: string; apiKey: string; enabled: string[]; defaultModel: string }
const blank = (provider: LlmProviderKind): Draft => ({ id: null, provider, name: LLM_PROVIDER_PRESETS[provider].label, baseUrl: LLM_PROVIDER_PRESETS[provider].baseUrl, apiKey: "", enabled: [], defaultModel: "" });
const fromProfile = (p: LlmProfileInfo): Draft => ({ id: p.id, provider: p.provider, name: p.name, baseUrl: p.baseUrl, apiKey: "", enabled: p.enabledModels, defaultModel: p.defaultModel });
/** Attributes that keep Chrome, Edge, 1Password and LastPass from treating these as login fields. */
const NO_FILL = { autoComplete: "off", "data-1p-ignore": "true", "data-lpignore": "true", "data-bwignore": "true", "data-form-type": "other" } as const;

/** Bring your own key: each provider has an encrypted key, a set of enabled models and one default model. */
export default function AiProviders() {
  const { canEdit } = useAdmin();
  const [profiles, setProfiles] = useState<LlmProfileInfo[]>([]);
  const [draft, setDraft] = useState<Draft>(blank("opencode-go"));
  const [models, setModels] = useState<LlmModelInfo[]>([]);
  const [filter, setFilter] = useState("");
  const [custom, setCustom] = useState("");
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => { api("GET /api/operator/profiles").then(setProfiles, (e: unknown) => toast(errorMessage(e), "warn")); }, []);
  useEffect(load, [load]);
  const preset = LLM_PROVIDER_PRESETS[draft.provider];
  const editing = profiles.find((p) => p.id === draft.id) ?? null;

  const pickProvider = (provider: LlmProviderKind) => { setDraft({ ...blank(provider), id: draft.id }); setModels([]); setFilter(""); };
  const startEdit = (p: LlmProfileInfo) => { setDraft(fromProfile(p)); setModels(p.enabledModels.map((id) => ({ id, name: id }))); setFilter(""); setReveal(false); };
  const reset = () => { setDraft(blank("opencode-go")); setModels([]); setFilter(""); setReveal(false); };
  const act = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await work(); toast(done, "ok"); load(); return true; } catch (e) { toast(errorMessage(e), "warn"); return false; } finally { setBusy(null); }
  };

  const fetchModels = async () => {
    setBusy("fetch");
    try {
      // A typed key (or a changed base URL) is tried as a draft; otherwise the saved key is used server-side.
      const body = editing && !draft.apiKey && draft.baseUrl === editing.baseUrl && draft.provider === editing.provider
        ? { profileId: editing.id }
        : { provider: draft.provider, ...(draft.baseUrl ? { baseUrl: draft.baseUrl } : {}), ...(draft.apiKey ? { apiKey: draft.apiKey } : {}) };
      const { models: list } = await api("POST /api/operator/profiles/fetch-models", { body });
      const known = new Set(list.map((m) => m.id));
      setModels([...list, ...draft.enabled.filter((id) => !known.has(id)).map((id) => ({ id, name: id }))]);
      toast(`${list.length} models found.`, "ok");
    } catch (e) { toast(errorMessage(e), "warn"); } finally { setBusy(null); }
  };
  const toggle = (id: string) => setDraft((d) => {
    const enabled = d.enabled.includes(id) ? d.enabled.filter((m) => m !== id) : [...d.enabled, id];
    return { ...d, enabled, defaultModel: enabled.includes(d.defaultModel) ? d.defaultModel : enabled[0] ?? "" };
  });
  const addCustom = () => {
    const id = custom.trim();
    if (!id) return;
    if (!models.some((m) => m.id === id)) setModels((list) => [...list, { id, name: id }]);
    if (!draft.enabled.includes(id)) toggle(id);
    setCustom("");
  };
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? models.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)) : models;
  }, [models, filter]);

  const save = async () => {
    const body = { provider: draft.provider, name: draft.name, enabledModels: draft.enabled, defaultModel: draft.defaultModel, ...(draft.baseUrl ? { baseUrl: draft.baseUrl } : {}), ...(draft.apiKey ? { apiKey: draft.apiKey } : {}) };
    const ok = await act("save", () => (draft.id
      ? api("PUT /api/operator/profiles/:id", { params: { id: draft.id }, body })
      : api("POST /api/operator/profiles", { body: { ...body, isDefault: profiles.length === 0 } })), draft.id ? `${draft.name} updated.` : `${draft.name} added.`);
    if (ok) reset();
  };

  return (
    <div className="grid gap-5" data-testid="settings-ai-providers">
      <Panel title="AI providers" note={<Badge tone="plain" icon={KeyRound}>Keys encrypted at rest</Badge>}>
        {profiles.length === 0 ? <Empty icon={Bot} title="No provider yet" body="Add one to use the Agent. Paste a key, press Fetch models and tick the models you want in the chat." /> : (
          <ul className="grid gap-2">
            {profiles.map((p) => (
              <li key={p.id} className="well flex flex-wrap items-center gap-3 px-3 py-2.5">
                <span className="min-w-0 flex-1"><span className="flex items-center gap-2 text-sm font-medium">{p.name}{p.isDefault && <Badge tone="info" icon={Star}>Default</Badge>}</span>
                  <span className="num block truncate text-2xs text-dim">{LLM_PROVIDER_PRESETS[p.provider].label} · {p.enabledModels.length} model{p.enabledModels.length === 1 ? "" : "s"} · default {p.defaultModel} · key {p.hasKey ? `…${p.keyHint}` : "missing"}</span></span>
                {canEdit && <Button size="sm" icon={Pencil} onClick={() => startEdit(p)}>Edit</Button>}
                {canEdit && !p.isDefault && <Button size="sm" onClick={() => void act(`def-${p.id}`, () => api("PUT /api/operator/profiles/:id", { params: { id: p.id }, body: { isDefault: true } }), `${p.name} is the default.`)}>Make default</Button>}
                {canEdit && <button type="button" className="icon-btn" aria-label={`Delete ${p.name}`} onClick={() => void act(`del-${p.id}`, () => api("DELETE /api/operator/profiles/:id", { params: { id: p.id } }), "Provider removed.")}><Trash2 size={15} aria-hidden /></button>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {canEdit && (
        <Panel title={draft.id ? `Edit ${editing?.name ?? "provider"}` : "Add a provider"} action={draft.id ? <Button size="sm" onClick={reset}>Cancel</Button> : undefined}>
          <form autoComplete="off" data-testid="ai-provider-form" className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Provider" id="ai-provider"><select id="ai-provider" className="input" value={draft.provider} onChange={(e) => pickProvider(e.target.value as LlmProviderKind)}>{LLM_PROVIDER_KINDS.map((k) => <option key={k} value={k}>{LLM_PROVIDER_PRESETS[k].label}</option>)}</select></Field>
              <Field label="Display name" id="sektor-provider-label"><input id="sektor-provider-label" name="sektor_provider_label" className="input" required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} {...NO_FILL} /></Field>
              <Field label="Base URL" id="sektor-endpoint-uri" hint={preset.baseUrl ? "Filled from the provider. Change it only for a proxy or gateway." : "Your provider's OpenAI-compatible base URL, usually ending in /v1."}>
                <input id="sektor-endpoint-uri" name="sektor_endpoint_uri" type="text" inputMode="url" spellCheck={false} className="input num" placeholder="https://api.example.com/v1" value={draft.baseUrl} onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })} {...NO_FILL} />
              </Field>
              <Field label="API key" id="sektor-provider-secret" hint={editing?.hasKey ? `Saved key ends in …${editing.keyHint}. Leave empty to keep it.` : "Stored with AES-GCM. Only the last four characters are shown again."}
                trailing={<button type="button" className="text-2xs text-soft hover:text-ink" onClick={() => setReveal((r) => !r)} aria-pressed={reveal}>{reveal ? <><EyeOff size={12} className="mr-1 inline" aria-hidden />Hide</> : <><Eye size={12} className="mr-1 inline" aria-hidden />Show</>}</button>}>
                {/* type=text with CSS masking avoids the browser's password manager entirely; "new-password" covers browsers that still look. */}
                <input id="sektor-provider-secret" name="sektor_provider_secret" type="text" autoComplete="new-password" spellCheck={false} data-1p-ignore="true" data-lpignore="true" data-bwignore="true" data-form-type="other"
                  className="input num" style={reveal ? undefined : { WebkitTextSecurity: "disc" } as React.CSSProperties} value={draft.apiKey} onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })} />
              </Field>
            </div>
            <details className="well px-3 py-2.5 text-[0.8125rem]" data-testid="ai-key-guide">
              <summary className="cursor-pointer font-medium">How to get a {preset.label} API key</summary>
              <ol className="mt-2 grid list-decimal gap-1 pl-5 text-soft">{preset.keySteps.map((step) => <li key={step}>{step}</li>)}</ol>
              {preset.keyUrl && <a className="mt-2 inline-block text-accent underline-offset-2 hover:underline" href={preset.keyUrl} target="_blank" rel="noreferrer noopener">Open the {preset.label} key page ↗</a>}
            </details>
            <div className="grid gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="label">Models</span>
                <Button size="sm" icon={RefreshCw} busy={busy === "fetch"} onClick={() => void fetchModels()} testId="ai-fetch-models" disabled={!draft.apiKey && !editing?.hasKey}>Fetch models</Button>
                <span className="text-2xs text-dim">{draft.enabled.length} enabled{draft.defaultModel ? ` · default ${draft.defaultModel}` : ""}</span>
              </div>
              {models.length > 0 && <input className="input" type="search" placeholder="Filter models" aria-label="Filter models" value={filter} onChange={(e) => setFilter(e.target.value)} {...NO_FILL} />}
              {models.length > 0 ? (
                <ul className="well grid max-h-72 gap-px overflow-auto p-1" data-testid="ai-model-list">
                  {shown.map((m) => {
                    const on = draft.enabled.includes(m.id);
                    return (
                      <li key={m.id} className="flex items-center gap-3 rounded px-2 py-1.5 hover:bg-raised">
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                          <input type="checkbox" checked={on} onChange={() => toggle(m.id)} />
                          <span className="min-w-0"><span className="num block truncate text-[0.8125rem]">{m.id}</span>{m.name !== m.id && <span className="block truncate text-2xs text-dim">{m.name}</span>}</span>
                        </label>
                        {m.contextWindow && <span className="num text-2xs text-dim">{Math.round(m.contextWindow / 1000)}k</span>}
                        {m.reasoning && <Badge tone="plain">reasoning</Badge>}
                        <label className="flex items-center gap-1 text-2xs text-soft"><input type="radio" name="sektor-default-model" checked={draft.defaultModel === m.id} disabled={!on} onChange={() => setDraft({ ...draft, defaultModel: m.id })} />Default</label>
                      </li>
                    );
                  })}
                  {shown.length === 0 && <li className="px-2 py-3 text-xs text-dim">No model matches "{filter}".</li>}
                </ul>
              ) : <p className="text-xs text-dim">Enter the key, then press Fetch models to load this provider's live list.</p>}
              <div className="flex gap-2">
                <input className="input num" placeholder="Add a model id by hand" aria-label="Custom model id" value={custom} onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustom(); } }} {...NO_FILL} />
                <Button onClick={addCustom} disabled={!custom.trim()}>Add</Button>
              </div>
            </div>
            <div><Button type="submit" variant="primary" icon={draft.id ? Pencil : Plus} busy={busy === "save"} disabled={!draft.name || draft.enabled.length === 0 || (draft.provider === "custom" && !draft.baseUrl)}>{draft.id ? "Save changes" : "Add provider"}</Button></div>
          </form>
        </Panel>
      )}
    </div>
  );
}
