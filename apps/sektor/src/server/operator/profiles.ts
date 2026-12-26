/** BYOK model profiles. Keys are AES-GCM encrypted at rest and never returned; only a 4-character hint is. */
import type { Hono } from "hono";
import { LLM_PROVIDER_PRESETS, llmFetchModelsSchema, llmProfileInputSchema, type LlmModelInfo, type LlmProfileInfo, type LlmProviderKind, type LlmWireFormat } from "@sektor/core";
import { newId, now, rows } from "../db";
import { ApiException, notFound, readBody, reply, type AppContext, type AppEnv } from "../http";
import { assertPublicHttps, safeFetch } from "../net";
import { decryptSecret, encryptSecret, envFlag, secretHint } from "../secrets";

export interface ProfileRow {
  id: string; name: string; provider: LlmProviderKind; model: string; base_url: string; wire: LlmWireFormat; api_key_enc: string; key_hint: string;
  max_tokens: number; is_default: number; created_at: string; updated_at: string; enabled_models_json?: string; default_model?: string;
}

/** Backwards compatible: empty default_model falls back to model, empty enabled list to [model]. */
export function profileModels(row: Pick<ProfileRow, "model" | "enabled_models_json" | "default_model">): { enabledModels: string[]; defaultModel: string } {
  let enabled: string[] = [];
  try { enabled = (JSON.parse(row.enabled_models_json || "[]") as unknown[]).filter((id): id is string => typeof id === "string" && id.length > 0); } catch { enabled = []; }
  const defaultModel = row.default_model || row.model || enabled[0] || "";
  if (enabled.length === 0 && defaultModel) enabled = [defaultModel];
  if (defaultModel && !enabled.includes(defaultModel)) enabled = [defaultModel, ...enabled];
  return { enabledModels: enabled, defaultModel };
}

export const toProfile = (row: ProfileRow): LlmProfileInfo => ({
  id: row.id, name: row.name, provider: row.provider, model: row.model, baseUrl: row.base_url, wire: row.wire, maxTokens: row.max_tokens,
  isDefault: row.is_default === 1, hasKey: row.api_key_enc !== "", keyHint: row.key_hint, createdAt: row.created_at, updatedAt: row.updated_at,
  ...profileModels(row),
});

/** Resolves the model list for a create/update: enabled ids are de-duplicated and always include the default. */
function resolveModels(input: { model?: string; enabledModels?: string[]; defaultModel?: string }, fallback?: ProfileRow): { model: string; enabled: string[] } {
  const current = fallback ? profileModels(fallback) : { enabledModels: [], defaultModel: "" };
  const enabledIn = input.enabledModels ?? (input.model && !fallback ? [input.model] : current.enabledModels);
  const model = input.defaultModel || input.model || (fallback && enabledIn.includes(current.defaultModel) ? current.defaultModel : "") || enabledIn[0] || "";
  if (!model) throw new ApiException("VALIDATION", "Pick at least one model (press Fetch models, or type a model id).", [{ path: "/enabledModels", message: "Pick at least one model." }]);
  return { model, enabled: [...new Set([model, ...enabledIn])] };
}

/** Normalises a provider's /models answer into {id, name, contextWindow?, reasoning?}. */
function normalizeModels(wire: LlmWireFormat, payload: unknown): LlmModelInfo[] {
  const root = (payload ?? {}) as Record<string, unknown>;
  const list = (Array.isArray(root.data) ? root.data : Array.isArray(root.models) ? root.models : []) as Record<string, unknown>[];
  const out: LlmModelInfo[] = [];
  for (const item of list) {
    const rawId = typeof item.id === "string" ? item.id : typeof item.name === "string" ? item.name : "";
    const id = wire === "gemini" ? rawId.replace(/^models\//, "") : rawId;
    if (!id) continue;
    if (wire === "gemini" && Array.isArray(item.supportedGenerationMethods) && !item.supportedGenerationMethods.includes("generateContent")) continue;
    const name = typeof item.display_name === "string" ? item.display_name : typeof item.displayName === "string" ? item.displayName : typeof item.name === "string" && wire !== "gemini" ? item.name : id;
    const ctx = typeof item.context_length === "number" ? item.context_length : typeof item.inputTokenLimit === "number" ? item.inputTokenLimit : typeof item.context_window === "number" ? item.context_window : undefined;
    const params = Array.isArray(item.supported_parameters) ? item.supported_parameters : [];
    const reasoning = item.thinking === true || params.includes("reasoning") || /\b(?:o\d|reason|think|r1)\b/i.test(id) || undefined;
    out.push({ id, name, ...(ctx ? { contextWindow: ctx } : {}), ...(reasoning ? { reasoning: true } : {}) });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id)).slice(0, 500);
}

const MOCK_MODELS: Record<LlmWireFormat, LlmModelInfo[]> = {
  anthropic: [{ id: "claude-haiku-5-5", name: "Claude Haiku 5.5", contextWindow: 200_000 }, { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", contextWindow: 1_000_000, reasoning: true }],
  openai: [{ id: "mock-fast", name: "Mock Fast", contextWindow: 128_000 }, { id: "mock-reasoner", name: "Mock Reasoner", contextWindow: 256_000, reasoning: true }],
  gemini: [{ id: "gemini-mock-flash", name: "Gemini Mock Flash", contextWindow: 1_000_000 }],
};

/** GET {baseUrl}/models with the provider's own auth header, SSRF-guarded, 8 s timeout, redirects refused. */
export async function fetchProviderModels(env: Env, endpoint: { baseUrl: string; wire: LlmWireFormat }, key: string): Promise<LlmModelInfo[]> {
  if (envFlag(env, "SEKTOR_MOCK_LLM")) return MOCK_MODELS[endpoint.wire];
  if (!key) throw new ApiException("BAD_REQUEST", "Enter the API key first, then fetch models.");
  const base = endpoint.baseUrl.replace(/\/+$/, "");
  const url = endpoint.wire === "gemini" ? `${base}/models?pageSize=200` : `${base}/models`;
  const headers: Record<string, string> = endpoint.wire === "anthropic" ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
    : endpoint.wire === "gemini" ? { "x-goog-api-key": key } : { Authorization: `Bearer ${key}` };
  const response = await safeFetch(url, { headers: { Accept: "application/json", ...headers } }, 8000, "Provider URL").catch((error: unknown) => {
    if (error instanceof ApiException) throw error;
    throw new ApiException("BAD_REQUEST", `Could not reach the provider: ${error instanceof Error ? error.message : String(error)}`);
  });
  if (!response.ok) {
    const hint = response.status === 401 || response.status === 403 ? " Check the API key." : response.status === 404 ? " Check the base URL." : "";
    throw new ApiException("BAD_REQUEST", `The provider answered ${response.status} for its model list.${hint}`);
  }
  return normalizeModels(endpoint.wire, await response.json().catch(() => ({})));
}

/** Preset providers keep their documented base URL; custom ones must be public HTTPS. */
function resolveEndpoint(provider: LlmProviderKind, baseUrl: string | undefined, wire: LlmWireFormat | undefined): { baseUrl: string; wire: LlmWireFormat } {
  const preset = LLM_PROVIDER_PRESETS[provider];
  const url = (baseUrl?.trim() || preset.baseUrl).replace(/\/+$/, "");
  if (!url) throw new ApiException("BAD_REQUEST", "A custom provider needs a base URL.");
  assertPublicHttps(url, "Base URL");
  return { baseUrl: url, wire: provider === "custom" ? (wire ?? "openai") : preset.wire };
}

export async function loadProfile(env: Env, id: string | undefined): Promise<{ row: ProfileRow; key: string }> {
  const row = id
    ? await env.DB.prepare("SELECT * FROM sektor_llm_profiles WHERE id = ?1").bind(id).first<ProfileRow>()
    : await env.DB.prepare("SELECT * FROM sektor_llm_profiles ORDER BY is_default DESC, created_at LIMIT 1").first<ProfileRow>();
  if (!row) throw new ApiException("BAD_REQUEST", "Add an AI provider in Settings → AI Providers first.");
  return { row, key: row.api_key_enc ? await decryptSecret(env, row.api_key_enc) : "" };
}

const ownerOnly = (c: AppContext) => {
  const principal = c.get("principal");
  if (principal.kind === "user" && principal.role !== "owner") throw new ApiException("FORBIDDEN", "Only an owner can manage AI provider keys.");
};

export function registerProfiles(app: Hono<AppEnv>): void {
  app.get("/api/operator/profiles", async (c) => {
    const result = await c.env.DB.prepare("SELECT * FROM sektor_llm_profiles ORDER BY is_default DESC, created_at").all<ProfileRow>();
    return reply(c, "GET /api/operator/profiles", rows<ProfileRow>(result).map(toProfile));
  });

  app.post("/api/operator/profiles", async (c) => {
    ownerOnly(c);
    const body = await readBody(c, llmProfileInputSchema, 8192);
    const { baseUrl, wire } = resolveEndpoint(body.provider, body.baseUrl, body.wire);
    const models = resolveModels(body);
    const id = newId("llm");
    const at = now();
    const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM sektor_llm_profiles").first<{ n: number }>();
    const isDefault = body.isDefault || !count?.n;
    const key = body.apiKey?.trim() ?? "";
    await c.env.DB.batch([
      ...(isDefault ? [c.env.DB.prepare("UPDATE sektor_llm_profiles SET is_default = 0")] : []),
      c.env.DB.prepare(`INSERT INTO sektor_llm_profiles (id, name, provider, model, base_url, wire, api_key_enc, key_hint, max_tokens, is_default, created_at, updated_at, enabled_models_json, default_model)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?12, ?4)`).bind(id, body.name, body.provider, models.model, baseUrl, wire, key ? await encryptSecret(c.env, key) : "", key ? secretHint(key) : "", body.maxTokens, isDefault ? 1 : 0, at, JSON.stringify(models.enabled)),
    ]);
    c.set("audit", { action: "operator.profile.create", target: `llm:${id}`, keys: { name: body.name, provider: body.provider, model: models.model } });
    return reply(c, "POST /api/operator/profiles", toProfile((await c.env.DB.prepare("SELECT * FROM sektor_llm_profiles WHERE id = ?1").bind(id).first<ProfileRow>())!), 201);
  });

  app.post("/api/operator/profiles/fetch-models", async (c) => {
    ownerOnly(c);
    const body = await readBody(c, llmFetchModelsSchema, 8192);
    if ("profileId" in body) {
      const { row, key } = await loadProfile(c.env, body.profileId);
      return reply(c, "POST /api/operator/profiles/fetch-models", { models: await fetchProviderModels(c.env, { baseUrl: row.base_url, wire: row.wire }, key) });
    }
    const endpoint = resolveEndpoint(body.provider, body.baseUrl, body.wire);
    return reply(c, "POST /api/operator/profiles/fetch-models", { models: await fetchProviderModels(c.env, endpoint, body.apiKey?.trim() ?? "") });
  });

  app.put("/api/operator/profiles/:id", async (c) => {
    ownerOnly(c);
    const body = await readBody(c, llmProfileInputSchema.partial(), 8192);
    const row = await c.env.DB.prepare("SELECT * FROM sektor_llm_profiles WHERE id = ?1").bind(c.req.param("id")).first<ProfileRow>();
    if (!row) throw notFound("The AI provider");
    const provider = body.provider ?? row.provider;
    const { baseUrl, wire } = resolveEndpoint(provider, body.baseUrl ?? (body.provider && body.provider !== row.provider ? undefined : row.base_url), body.wire ?? row.wire);
    const key = body.apiKey === undefined ? null : body.apiKey.trim();
    const models = resolveModels(body, row);
    await c.env.DB.batch([
      ...(body.isDefault ? [c.env.DB.prepare("UPDATE sektor_llm_profiles SET is_default = 0")] : []),
      c.env.DB.prepare(`UPDATE sektor_llm_profiles SET name = ?2, provider = ?3, model = ?4, base_url = ?5, wire = ?6, api_key_enc = ?7, key_hint = ?8, max_tokens = ?9, is_default = ?10, updated_at = ?11, enabled_models_json = ?12, default_model = ?4 WHERE id = ?1`)
        .bind(row.id, body.name ?? row.name, provider, models.model, baseUrl, wire,
          key === null ? row.api_key_enc : key ? await encryptSecret(c.env, key) : "", key === null ? row.key_hint : key ? secretHint(key) : "",
          body.maxTokens ?? row.max_tokens, body.isDefault ? 1 : row.is_default, now(), JSON.stringify(models.enabled)),
    ]);
    c.set("audit", { action: "operator.profile.update", target: `llm:${row.id}` });
    return reply(c, "PUT /api/operator/profiles/:id", toProfile((await c.env.DB.prepare("SELECT * FROM sektor_llm_profiles WHERE id = ?1").bind(row.id).first<ProfileRow>())!));
  });

  app.delete("/api/operator/profiles/:id", async (c) => {
    ownerOnly(c);
    const result = await c.env.DB.prepare("DELETE FROM sektor_llm_profiles WHERE id = ?1").bind(c.req.param("id")).run();
    if (!result.meta.changes) throw notFound("The AI provider");
    c.set("audit", { action: "operator.profile.delete", target: `llm:${c.req.param("id")}` });
    return reply(c, "DELETE /api/operator/profiles/:id", { deleted: true });
  });
}
