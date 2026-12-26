/**
 * Operator tool runner. The browser drives the loop; each tool call lands here and is checked against the same policy
 * the UI shows. Pages, sections, theme, facts, stock lookups, verify and the repo run as direct in-process service
 * calls. The long tail (sectors, media, blog, SEO, redirects, webhooks) is dispatched through the same Hono router
 * in-process with the caller's principal attached, so its Zod validation, _rev guards, audit and webhooks still apply
 * without a second cookie hash, session lookup or CSRF check.
 */
import {
  OPERATOR_MODES, compactToolResult, deepEqual, deriveAgentFocusTarget, evaluateOperatorPermission, hydrateDefaults, isOperatorTool,
  classifyRepoPath, repoCommitRequestSchema, themeTokensSchema,
  type AgentFocusTarget, type ApiResponse, type PageContent, type PolicyContext, type SectionInstance,
} from "@sektor/core";
import type { Hono } from "hono";
import { z } from "zod";
import { internalRequest } from "../auth";
import { ensureEntry } from "../branches";
import { loadContext, parse, type SiteContext } from "../db";
import { emitAfter } from "../events";
import { ApiException, readBody, reply, validate, type AppContext, type AppEnv } from "../http";
import { verify } from "../mcp";
import { assertNewSlug, assertRev, deletePageStatements, draftOf, getPage, reportFor, savePage } from "../pages";
import { cmsPatch } from "../patching";
import { CORE_MANIFEST, assertRepoAccess, commitRepo, loadRepoTree, readRepoFile, repoConfig, searchRepo } from "../repo";
import { factRefs, themeState, toFactRecords } from "../settings";
import type { ScopeTarget } from "../tables";
import { ensureScopeSnapshotted } from "./sessions";
import { hasCap, renderContextBlock, type KbHit, type KbSource } from "@sektor/core";
import { connectionMode } from "../connection";
import { searchKnowledge } from "../kb/search";
import { forgetMemory, listMemory, supersedeMemory, writeMemory } from "../memory";
import { addComment, getItem, listComments, loadBoard, proposePlan, submitItem } from "../../sectors/next-pass/service";
import type { Principal } from "../http";

/** The user's own words asked the agent to remember something (the only time it may write user memory directly). */
export const userAskedToRemember = (text: string | undefined) => Boolean(text && /\b(remember|don'?t forget|note (that|this)|keep in mind|from now on)\b/i.test(text));

const toolRequestSchema = z.strictObject({
  call: z.strictObject({ name: z.string().max(40), args: z.record(z.string(), z.unknown()) }),
  mode: z.enum(OPERATOR_MODES),
  /** Set by the UI after the user pressed Approve on an "ask" card. */
  approved: z.boolean().optional(),
  /** Worktree mode: page edits go to this content branch until Merge & Publish. */
  branch: z.string().regex(/^[a-z0-9-]{1,48}$/).nullable().optional(),
  /** The open turn checkpoint; the first mutating call per scope captures only the rows it touches. */
  turnId: z.string().max(64).optional(),
  /** v2.4.0: the user's message for this turn (memory.remember needs the user's own ask) and whether the turn saw untrusted text. */
  userText: z.string().max(8000).optional(),
  tainted: z.boolean().optional(),
});

type Json = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
/** Rows a mutating call is about to touch, for the lazy turn checkpoint. Branch writes stay in the branch sandbox. */
function scopesFor(name: string, action: string, args: Json, branch: string | null | undefined): ScopeTarget[] {
  const slug = s(args.slug) || "home";
  const t = (table: ScopeTarget["table"], col: string | null, value: string | null): ScopeTarget => ({ table, col, value });
  switch (name) {
    case "pages":
    case "sections":
      if (branch) return [];
      if (action === "delete") return [t("sektor_pages", "slug", slug), t("sektor_page_revisions", "slug", slug), t("sektor_facts_refs", "page_slug", slug)];
      return [t("sektor_pages", "slug", slug)];
    case "blog": {
      const post = s(obj(args.post).slug) || s(args.slug);
      return post ? [t("sektor_blog_posts", "slug", post)] : [];
    }
    case "sectors": {
      const sector = s(args.slug) || s(obj(args.spec).slug) || (action === "apply_template" ? "product-catalogue" : "");
      if (!sector) return [];
      if ((action === "update_record" || action === "delete_record") && s(args.id)) return [t("sektor_module_records", "id", s(args.id))];
      if (action === "create_record") return [t("sektor_module_records", "module_slug", sector)];
      return [t("sektor_modules", "slug", sector), t("sektor_sector_installs", "slug", sector), t("sektor_module_records", "module_slug", sector)];
    }
    case "stock": return s(args.sku) ? [t("sektor_stock_items", "sku", s(args.sku))] : [];
    case "media": return s(args.id) ? [t("sektor_media", "id", s(args.id))] : [];
    case "site_config":
      if (action === "update_fact") return [t("sektor_facts", "key", s(args.key))];
      if (action === "update_theme") return [t("sektor_theme", null, null)];
      if (action === "set_i18n") return [t("sektor_i18n_config", null, null)];
      return [];
    case "seo":
      if (action === "fix") return [t("sektor_pages", "slug", slug)];
      if (action === "set_config") return [t("sektor_seo_config", null, null)];
      if (action === "autoconfig") return [t("sektor_seo_config", null, null), t("sektor_pages", null, null)];
      return [];
    case "ops":
      if (action === "add_redirect") return [t("sektor_redirects", "from_path", s(args.from))];
      if (action === "delete_redirect") return [t("sektor_redirects", "id", s(args.id))];
      return [];
    default: return [];
  }
}

const escapePointer = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");

export function registerTools(app: Hono<AppEnv>): void {
  app.post("/api/operator/tool", async (c) => {
    const principal = c.get("principal");
    if (principal.role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot run Operator tools.");
    const body = await readBody(c, toolRequestSchema, 256 * 1024);
    if (!isOperatorTool(body.call.name)) throw new ApiException("BAD_REQUEST", `Unknown tool "${body.call.name}".`);
    const name = body.call.name;
    const args = body.call.args;
    const action = s(args.action);
    // The GitHub token is decrypted only for repo calls; every other tool skips that D1 read and AES decrypt.
    if (name === "repo_code" && (await connectionMode(c.env)) !== "github") throw new ApiException("FORBIDDEN", "Code tools need the GitHub connection mode. File the change in Next Pass instead.");
    const repo = name === "repo_code" ? await repoConfig(c.env) : null;
    const policy: PolicyContext = {
      allowDirectMainCommit: repo?.allowDirectMainCommit ?? false, allowCorePathEdits: repo?.allowCorePathEdits ?? false,
      isCorePath: (path: string) => classifyRepoPath(path, CORE_MANIFEST) === "core",
    };
    const permission = evaluateOperatorPermission(body.mode, { name, args }, policy);
    if (permission.decision === "deny") throw new ApiException("FORBIDDEN", permission.reason);
    if (permission.decision === "ask" && !body.approved) throw new ApiException("FORBIDDEN", "This action waits for your approval.");
    if (permission.risk !== "read") {
      if (body.turnId) await ensureScopeSnapshotted(c.env, body.turnId, scopesFor(name, action, args, body.branch));
      c.set("audit", { action: `operator.${name}.${action}`, target: s(args.slug) || s(args.sku) || s(args.id) || s(args.path) || name, keys: args });
    }

    // Knowledge, memory and backlog calls run as the agent: it never inherits human-only powers, and a tainted turn proposes.
    const agent = { ...principal, actor: "agent", tainted: body.tainted === true } as Principal;
    const { result, status } = name === "recall" || name === "memory" || name === "backlog"
      ? await runKnowledgeTool(c.env, agent, name, action, args, userAskedToRemember(body.userText))
      : await runTool(app, c, name, action, args, body.branch ?? null);
    const focus = deriveAgentFocusTarget(name, args, status ?? (permission.risk === "read" ? "reading" : "applied"));
    return reply(c, "POST /api/operator/tool", { result: compactToolResult(result), focus, risk: permission.risk });
  });
}

async function runTool(app: Hono<AppEnv>, c: AppContext, name: string, action: string, args: Json, branch: string | null): Promise<{ result: unknown; status?: AgentFocusTarget["status"] }> {
  const env = c.env;
  const principal = c.get("principal");
  const author = principal.label;
  const origin = new URL(c.req.url).origin;
  /** In-process call into one of our routes as the same principal (no loopback HTTP, no re-authentication). */
  const call = async <T = unknown>(method: string, path: string, json?: unknown): Promise<T> => {
    const request = internalRequest(origin + path, { method, headers: { Origin: origin, ...(json === undefined ? {} : { "Content-Type": "application/json" }) }, body: json === undefined ? undefined : JSON.stringify(json) }, principal);
    const res = await app.fetch(request, env, c.executionCtx);
    const payload = (await res.json().catch(() => null)) as ApiResponse<T> | null;
    if (payload?.ok) return payload.data;
    throw new ApiException(payload && !payload.ok ? payload.error.code : "INTERNAL", payload && !payload.ok ? payload.error.message : `${method} ${path} failed (${res.status}).`, payload && !payload.ok ? payload.error.details : undefined);
  };
  const enc = encodeURIComponent;
  const slug = s(args.slug) || "home";

  /** Draft (or worktree branch) edit through one content transform. Branch mode never touches draft_sections. */
  const editPage = async (target: string, change: (content: PageContent, ctx: SiteContext) => PageContent): Promise<Json> => {
    if (branch) {
      const entry = await ensureEntry(env, branch, target);
      const before = parse<PageContent>(entry.doc);
      const after = change(structuredClone(before), await loadContext(env));
      const ops = (["title", "seo", "sections"] as const).filter((key) => !deepEqual(before[key], after[key])).map((key) => ({ op: "replace", path: `/${key}`, value: after[key] }));
      if (ops.length === 0) return { slug: target, branch, changed: false };
      const patched = await cmsPatch(env, { mode: "page", slug: target, _rev: entry.base_rev, ops, dryRun: false, publish: false, branch } as Parameters<typeof cmsPatch>[1], `operator:${author}`);
      return { slug: target, branch, changed: true, score: patched.result.report?.score, order: after.sections.map((section) => section.id) };
    }
    const [ctx, row] = await Promise.all([loadContext(env), getPage(env, target)]);
    const before = draftOf(row);
    const after = change(structuredClone(before), ctx);
    if (deepEqual(before, after)) return { slug: target, _rev: row.rev, changed: false };
    const detail = await savePage(env, ctx, { before: row, slug: target, content: after, publish: false, kind: "save", author });
    return { slug: target, _rev: detail._rev, changed: true, score: detail.report.score, order: detail.draftSections.map((section) => section.id) };
  };

  switch (`${name}.${action}`) {
    /* ---------------- pages (direct) ---------------- */
    case "pages.list": return { result: (await loadContext(env)).pages };
    case "pages.get": {
      if (branch) {
        const entry = await ensureEntry(env, branch, slug);
        const doc = parse<PageContent>(entry.doc);
        return { result: { slug, branch, _rev: entry.base_rev, title: doc.title, seo: doc.seo, sections: doc.sections } };
      }
      const [ctx, row] = await Promise.all([loadContext(env), getPage(env, slug)]);
      const draft = draftOf(row);
      return { result: { slug, title: draft.title, _rev: row.rev, status: row.status, seo: draft.seo, sections: draft.sections, score: reportFor(ctx, draft).score } };
    }
    case "pages.create": {
      if (branch) throw new ApiException("BAD_REQUEST", "Create the page outside the worktree branch first, then edit it in the branch.");
      assertNewSlug(slug);
      const ctx = await loadContext(env);
      if (ctx.pages.some((page) => page.slug === slug)) throw new ApiException("CONFLICT", `A page already uses "/${slug}".`);
      const title = s(args.title) || slug;
      const content = { title, seo: { title, description: "", ...obj(args.seo) }, sections: Array.isArray(args.sections) ? args.sections : [] } as PageContent;
      const detail = await savePage(env, ctx, { before: null, slug, content, publish: false, kind: "save", author });
      return { result: { slug, _rev: detail._rev, status: detail.status, score: detail.report.score }, status: "editing" };
    }
    case "pages.set_seo":
      return { result: await editPage(slug, (content) => ({ ...content, seo: { ...content.seo, ...obj(args.seo) } as PageContent["seo"] })), status: "editing" };
    case "pages.patch": {
      const ops = Array.isArray(args.ops) ? args.ops : [];
      const rev = n(args._rev) ?? (branch ? (await ensureEntry(env, branch, slug)).base_rev : (await getPage(env, slug)).rev);
      return { result: await cmsPatch(env, { mode: "page", slug, _rev: rev, ops, dryRun: false, publish: false, ...(branch ? { branch } : {}) } as Parameters<typeof cmsPatch>[1], `operator:${author}`) };
    }
    case "pages.update_section": {
      const id = s(args.sectionId);
      const props = obj(args.props);
      let before: Json | null = null;
      const saved = await editPage(slug, (content) => {
        const target = content.sections.find((section) => section.id === id);
        if (!target) throw new ApiException("NOT_FOUND", `No section "${id}" on ${slug}.`);
        before = Object.fromEntries(Object.keys(props).map((key) => [key, (target.props as Json)[key] ?? null]));
        target.props = { ...target.props, ...props } as SectionInstance["props"];
        return content;
      });
      // The diff comes back with the result, so the browser no longer pre-fetches the page.
      return { result: { ...saved, sectionId: id, diff: { before, after: props } }, status: "editing" };
    }
    case "pages.publish": {
      if (branch) throw new ApiException("BAD_REQUEST", "Pages in a worktree branch go live with Merge & Publish.");
      const [ctx, row] = await Promise.all([loadContext(env), getPage(env, slug)]);
      if (n(args._rev) !== undefined) assertRev(row.rev, n(args._rev)!);
      const detail = await savePage(env, ctx, { before: row, slug, content: draftOf(row), publish: true, kind: "publish", author });
      emitAfter(c, "page.published", { slug, title: detail.title, rev: detail._rev });
      return { result: { slug, _rev: detail._rev, status: detail.status } };
    }
    case "pages.delete": {
      if (branch) throw new ApiException("BAD_REQUEST", "Pages cannot be deleted from a worktree branch.");
      if (slug === "home") throw new ApiException("CONFLICT", "The home page cannot be deleted.");
      await getPage(env, slug);
      await env.DB.batch(deletePageStatements(env, slug));
      return { result: { slug, deleted: true } };
    }

    /* ---------------- sections (direct) ---------------- */
    case "sections.types": {
      const ctx = await loadContext(env);
      return { result: ctx.manifest.sections.map((schema) => ({ type: schema.type, label: schema.label, fields: schema.fields.map((field) => `${field.key}:${field.type}`).join(",") })) };
    }
    case "sections.add":
    case "sections.block_tree": {
      const input = obj(args.section);
      const type = action === "block_tree" ? "block-tree" : s(input.type);
      let id = s(input.id) || s(args.sectionId) || type;
      const saved = await editPage(slug, (content, ctx) => {
        const schema = ctx.manifest.sections.find((item) => item.type === type);
        if (!schema) throw new ApiException("BAD_REQUEST", `Unknown section type "${type}".`);
        for (let i = 2; content.sections.some((section) => section.id === id); i++) id = `${type}-${i}`;
        const props = action === "block_tree" ? { tree: args.tree } : obj(input.props);
        const at = n(args.index);
        content.sections.splice(at === undefined ? content.sections.length : Math.max(0, Math.min(at, content.sections.length)), 0, { id, type, props: { ...hydrateDefaults(schema.fields), ...props } } as SectionInstance);
        return content;
      });
      args.sectionId = id;
      return { result: { ...saved, sectionId: id }, status: "editing" };
    }
    case "sections.remove": {
      const id = s(args.sectionId);
      const saved = await editPage(slug, (content) => {
        if (!content.sections.some((section) => section.id === id)) throw new ApiException("NOT_FOUND", `No section "${id}" on ${slug}.`);
        return { ...content, sections: content.sections.filter((section) => section.id !== id) };
      });
      return { result: { ...saved, removed: id } };
    }
    case "sections.move": {
      const id = s(args.sectionId);
      return {
        result: await editPage(slug, (content) => {
          const from = content.sections.findIndex((section) => section.id === id);
          if (from < 0) throw new ApiException("NOT_FOUND", `No section "${id}" on ${slug}.`);
          const [moved] = content.sections.splice(from, 1);
          content.sections.splice(Math.max(0, Math.min(n(args.index) ?? 0, content.sections.length)), 0, moved!);
          return content;
        }),
      };
    }

    /* ---------------- sectors, media, blog (in-process router) ---------------- */
    case "sectors.list": {
      const reg = await call<{ sectors: { slug: string; name: string; tier: string; installed: boolean }[] }>("GET", "/api/sectors/registry");
      return { result: reg.sectors.map(({ slug: id, name: label, tier, installed }) => ({ slug: id, name: label, tier, installed })) };
    }
    case "sectors.install": return { result: await call("POST", `/api/sectors/install/${enc(s(args.slug))}`, {}) };
    case "sectors.records": return { result: await call("GET", `/api/modules/${enc(s(args.slug))}/records?limit=50`) };
    case "sectors.create_record": return { result: await call("POST", `/api/modules/${enc(s(args.slug))}/records`, { data: args.data ?? {}, status: "published" }) };
    case "sectors.update_record": {
      const rev = n(args._rev) ?? (await call<{ _rev: number }>("GET", `/api/modules/${enc(s(args.slug))}/records/${enc(s(args.id))}`))._rev;
      return { result: await call("PUT", `/api/modules/${enc(s(args.slug))}/records/${enc(s(args.id))}`, { _rev: rev, data: args.data ?? {} }) };
    }
    case "sectors.delete_record": return { result: await call("DELETE", `/api/modules/${enc(s(args.slug))}/records/${enc(s(args.id))}`) };
    case "sectors.create_custom": return { result: await call("POST", "/api/sectors/custom", args.spec ?? {}) };
    case "sectors.apply_template": return { result: await call("POST", `/api/sectors/${enc(s(args.slug) || "product-catalogue")}/apply-template`, { templateId: s(args.templateId), strategy: "merge" }) };
    case "media.list": return { result: await call("GET", "/api/media") };
    case "media.get": return { result: await call("GET", `/api/media/${enc(s(args.id))}`) };
    case "media.update": {
      const patch: Json = {};
      if (typeof args.alt === "string") patch.alt = args.alt;
      if (n(args.focalX) !== undefined) patch.focalX = args.focalX;
      if (n(args.focalY) !== undefined) patch.focalY = args.focalY;
      return { result: await call("PUT", `/api/media/${enc(s(args.id))}`, patch) };
    }
    case "blog.list": return { result: await call("GET", "/api/blog") };
    case "blog.get": return { result: await call("GET", `/api/blog/${enc(slug)}`) };
    case "blog.create": return { result: await call("POST", "/api/blog", args.post ?? {}) };
    case "blog.update": {
      const rev = n(args._rev) ?? (await call<{ _rev: number }>("GET", `/api/blog/${enc(slug)}`))._rev;
      return { result: await call("PUT", `/api/blog/${enc(slug)}`, { ...obj(args.post), _rev: rev }) };
    }
    case "blog.publish": {
      const rev = n(args._rev) ?? (await call<{ _rev: number }>("GET", `/api/blog/${enc(slug)}`))._rev;
      return { result: await call("POST", `/api/blog/${enc(slug)}/publish`, { _rev: rev }) };
    }
    case "blog.delete": return { result: await call("DELETE", `/api/blog/${enc(slug)}`) };

    /* ---------------- stock: single-row lookups ---------------- */
    case "stock.list":
    case "stock.low": {
      const listed = await env.DB.prepare(`SELECT sku, name, qty, low_stock_threshold AS threshold FROM sektor_stock_items ${action === "low" ? "WHERE qty <= low_stock_threshold " : ""}ORDER BY sku LIMIT 100`).all();
      return { result: listed.results };
    }
    case "stock.adjust":
    case "stock.set": {
      const item = await env.DB.prepare("SELECT id, qty FROM sektor_stock_items WHERE sku = ?1").bind(s(args.sku)).first<{ id: string; qty: number }>();
      if (!item) throw new ApiException("NOT_FOUND", `No SKU "${s(args.sku)}".`);
      const delta = action === "set" ? (n(args.qty) ?? item.qty) - item.qty : n(args.delta) ?? 0;
      return { result: await call("PATCH", "/api/sectors/stock-manager/items/bulk", { updates: [{ id: item.id, delta }], reason: s(args.reason) || "Operator" }) };
    }

    /* ---------------- site config ---------------- */
    case "site_config.facts": {
      const [ctx, refs] = await Promise.all([loadContext(env), factRefs(env)]);
      return { result: toFactRecords(ctx, refs) };
    }
    case "site_config.update_fact": {
      const key = s(args.key);
      const existing = await env.DB.prepare("SELECT label, type FROM sektor_facts WHERE key = ?1").bind(key).first<{ label: string; type: string }>();
      const value = args.value;
      const type = existing?.type ?? (typeof value === "number" ? "number" : typeof value === "boolean" ? "boolean" : "text");
      return { result: await call("PUT", "/api/settings/facts", { facts: [{ key, label: existing?.label ?? key, type, value }] }) };
    }
    case "site_config.theme": return { result: themeState(await loadContext(env)) };
    case "site_config.update_theme": {
      const ctx = await loadContext(env);
      const tokens = validate(themeTokensSchema.partial(), obj(args.tokens));
      const ops = Object.entries(tokens).map(([key, value]) => ({ op: "replace", path: `/${escapePointer(key)}`, value }));
      if (ops.length === 0) throw new ApiException("BAD_REQUEST", "Send at least one theme token.");
      // cmsPatch re-validates the full token set and runs the APCA contrast gate before writing.
      const patched = await cmsPatch(env, { mode: "theme", _rev: ctx.theme.rev, ops, dryRun: false, publish: false, label: "Agent theme edit" } as Parameters<typeof cmsPatch>[1], `operator:${author}`);
      return { result: patched.result };
    }
    case "site_config.i18n": return { result: await call("GET", "/api/settings/i18n") };
    case "site_config.set_i18n": return { result: await call("PUT", "/api/settings/i18n", args.config ?? {}) };

    /* ---------------- ops and seo ---------------- */
    case "ops.verify": return { result: (await verify(env, { scope: (s(args.scope) || "site") as "site", ...(args.slug ? { slug } : {}) } as Parameters<typeof verify>[1])).content };
    case "ops.alerts": return { result: await call("GET", "/api/alerts/urgent") };
    case "ops.redirects": return { result: await call("GET", "/api/sectors/redirects-manager/rules") };
    case "ops.add_redirect": return { result: await call("POST", "/api/sectors/redirects-manager/rules", { from: s(args.from), to: s(args.to), status: n(args.status) === 302 ? 302 : 301 }) };
    case "ops.delete_redirect": return { result: await call("DELETE", `/api/sectors/redirects-manager/rules/${enc(s(args.id))}`) };
    case "ops.webhooks": return { result: await call("GET", "/api/sectors/webhooks-automation/hooks") };
    case "ops.create_webhook": {
      const events = Array.isArray(args.events) ? args.events.filter((event): event is string => typeof event === "string") : [];
      return { result: await call("POST", "/api/sectors/webhooks-automation/hooks", { name: s(args.name) || "Agent webhook", url: s(args.url), events, enabled: args.enabled !== false }) };
    }
    case "ops.toggle_webhook": return { result: await call("PUT", `/api/sectors/webhooks-automation/hooks/${enc(s(args.id))}`, { enabled: args.enabled !== false }) };
    case "seo.config": return { result: await call("GET", "/api/seo/config") };
    case "seo.set_config": {
      const current = await call<Json>("GET", "/api/seo/config");
      return { result: await call("PUT", "/api/seo/config", { ...current, ...obj(args.config) }) };
    }
    case "seo.audit": return { result: await call("GET", "/api/seo/audit") };
    case "seo.autoconfig": return { result: await call("POST", "/api/seo/autoconfig", { publish: args.publish === true }) };
    case "seo.fix": return { result: await call("POST", "/api/seo/fix", { slug, ...(Array.isArray(args.issueIds) ? { issueIds: args.issueIds } : {}), publish: args.publish === true }) };

    /* ---------------- repo (direct services) ---------------- */
    case "repo_code.tree": {
      assertRepoAccess(principal, "repo:read");
      const tree = await loadRepoTree(env, s(args.path));
      return { result: { map: tree.compactMap, tokens: tree.mapTokens, truncated: tree.truncated } };
    }
    case "repo_code.search":
      assertRepoAccess(principal, "repo:read");
      return { result: await searchRepo(env, s(args.query), s(args.prefix), n(args.maxMatches) ?? 40) };
    case "repo_code.read":
      assertRepoAccess(principal, "repo:read");
      return { result: await readRepoFile(env, s(args.path), n(args.start), n(args.end)) };
    case "repo_code.commit": {
      assertRepoAccess(principal, "repo:write");
      const input = validate(repoCommitRequestSchema, { message: s(args.message) || "Operator change", files: args.files ?? [], target: s(args.target) === "direct_main" ? "direct_main" : "branch" });
      return { result: await commitRepo(env, input, author) };
    }
    default:
      throw new ApiException("BAD_REQUEST", `${name} has no action "${action}". preview_inspect and plan run in your browser.`);
  }
}

/* ---------------- v2.4.0: recall, memory, backlog ---------------- */
async function runKnowledgeTool(env: Env, agent: Principal, name: string, action: string, args: Json, userAsked: boolean): Promise<{ result: unknown; status?: AgentFocusTarget["status"] }> {
  switch (`${name}.${action}`) {
    case "recall.search":
    case "recall.get": {
      const sources = Array.isArray(args.sources) ? (args.sources.filter((x) => typeof x === "string") as KbSource[]) : undefined;
      const k = Math.min(20, Math.max(1, n(args.k) ?? 8));
      const tag = s(args.tag);
      const found = await searchKnowledge(env, agent, { query: s(args.query) || tag, sources, k, budgetTokens: 2400, pinnedTags: tag ? [tag] : undefined });
      let hits: KbHit[] = found.hits;
      // Code is never indexed: GitHub-mode maintainers get a live repository search instead.
      if (action === "search" && s(args.query) && (!sources || sources.includes("code")) && hasCap(agent, "code.maintain") && (await connectionMode(env)) === "github") {
        const repo = await searchRepo(env, s(args.query), "", 8).catch(() => null);
        if (repo) hits = hits.concat(repo.matches.map((m) => ({ tag: `[c:${m.path}:${m.line}]`, source: "code" as const, sourceId: `${m.path}:${m.line}`, title: m.path, text: m.text, author: null, untrusted: false, score: 0, tokens: Math.ceil(m.text.length / 4) })));
      }
      return { result: { mode: found.mode, context: renderContextBlock(hits), tags: hits.map((h) => h.tag), ...(hits.some((h) => h.untrusted) ? { tainted: true } : {}) } };
    }
    case "memory.list": return { result: (await listMemory(env, agent, { limit: 40 })).map(({ id, scope, kind, title, body, pinned }) => ({ id, scope, kind, title, body, pinned })) };
    case "memory.search": return { result: (await listMemory(env, agent, { query: s(args.query), limit: 20 })).map(({ id, scope, kind, title, body }) => ({ id, scope, kind, title, body })) };
    case "memory.remember": {
      const note = await writeMemory(env, agent, { scope: "user", kind: (s(args.kind) || "fact") as "fact", title: s(args.title), body: s(args.body) }, { userAsked });
      return { result: { id: note.id, status: note.status, scope: note.scope } };
    }
    case "memory.propose": {
      const scope = s(args.scope) || "org";
      const note = await writeMemory(env, agent, { scope: scope as "org", kind: (s(args.kind) || "fact") as "fact", title: s(args.title), body: s(args.body) });
      return { result: { id: note.id, status: note.status, scope: note.scope } };
    }
    case "memory.supersede": {
      const note = await supersedeMemory(env, agent, s(args.id), { scope: "user", kind: (s(args.kind) || "fact") as "fact", title: s(args.title), body: s(args.body) }, { userAsked });
      return { result: { id: note.id, status: note.status } };
    }
    case "memory.forget": await forgetMemory(env, agent, s(args.id)); return { result: { forgotten: s(args.id) } };
    case "backlog.list": {
      const board = await loadBoard(env, agent, { status: s(args.status) || undefined });
      const items = board.items.slice(0, 40).map(({ id, title, status, severity, area, votes, targetVersion, untrusted }) => ({ id, title, status, severity, area, votes, targetVersion, untrusted }));
      return { result: { items, ...(items.some((i) => i.untrusted) ? { tainted: true } : {}) } };
    }
    case "backlog.get": {
      const item = await getItem(env, agent, s(args.id));
      const comments = (await listComments(env, agent, item)).slice(-10);
      // Any comment not written by a signed-in editor or owner counts as untrusted text for the rest of the turn.
      return { result: { item, comments, ...(item.untrusted || comments.some((c) => c.untrusted) ? { tainted: true } : {}) } };
    }
    case "backlog.submit": {
      const made = await submitItem(env, agent, { title: s(args.title), body: s(args.body), kind: (s(args.kind) || "friction") as "friction", area: s(args.area), proposedFix: s(args.proposedFix) }, "in-app-agent");
      return { result: { id: made.item.id, status: made.item.status, similar: made.similar } };
    }
    case "backlog.comment": return { result: await addComment(env, agent, s(args.id), s(args.comment)) };
    case "backlog.propose_plan_edit": {
      const plan = await proposePlan(env, agent, s(args.targetVersion), s(args.plan), s(args.summary) || "Agent plan edit");
      return { result: { targetVersion: plan.targetVersion, proposalPending: Boolean(plan.proposal) } };
    }
    default: throw new ApiException("BAD_REQUEST", `${name} has no action "${action}".`);
  }
}
