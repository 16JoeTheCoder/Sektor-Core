/** POST /mcp: stateless Streamable HTTP with JSON responses and exactly five tools. */
import type { Hono } from "hono";
import { z } from "zod";
import {
  APP_VERSION, checkTheme, estimateTokens, factValueSchema, BRIEF_TOKEN_BUDGET, isPlainObject, keySchema, MCP_TOOLS, mcpInputs, pageToMarkdown, postToMarkdown, resolveSections, resolveSeo, slugSchema,
  type McpToolName,
} from "@sektor/core";
import { writeAudit } from "./audit";
import { authenticate } from "./auth";
import { getPost, listPosts, toPost } from "./blog";
import { createBranch, discardBranch, listBranches, mergeBranch } from "./branches";
import { siteBrief } from "./dashboard";
import { loadContext, newId, now, rows } from "./db";
import { ApiException, defer, errorResponse, notFound, readJson, toApiException, validate, type AppContext, type AppEnv, type Principal } from "./http";
import { TOOL_DEFINITIONS } from "./mcp-tools";
import { listMedia } from "./media";
import { findRecord, getCustomModule, getModule, listModules, listRecords, setModuleConfig } from "./modules";
import { draftOf, getPage, isInSync, listPages, liveOf, reportFor, rescorePages, toDetail } from "./pages";
import { cmsPatch, rollbackSnapshot } from "./patching";
import { factRefs, factsDoc, themeState, toFactRecords, writeFacts } from "./settings";
import { listSnapshots } from "./snapshots";
import { OPEN_PACKETS_SQL, telemetryStatement, toPacket } from "./telemetry";

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const BODY_LIMIT = 256 * 1024;

interface ToolReply { content: Record<string, unknown>; saved?: number; target?: string; keys?: unknown }
type Args<K extends McpToolName> = z.output<(typeof mcpInputs)[K]>;

function need(value: string | undefined, name: string): string {
  if (!value) throw new ApiException("BAD_REQUEST", `"${name}" is required here.`);
  return value;
}

async function read(env: Env, args: Args<"cms_read">, origin: string): Promise<ToolReply> {
  const limit = args.limit ?? 20;
  switch (args.target) {
    case "pages": {
      const pages = await listPages(env);
      return { content: { pages: pages.slice(0, limit), total: pages.length } };
    }
    case "page": {
      const [ctx, row] = await Promise.all([loadContext(env), getPage(env, need(args.slug, "slug"))]);
      const useDraft = args.draft ?? true;
      if (!useDraft && row.status !== "published") throw notFound("A published version of this page");
      const content = useDraft ? draftOf(row) : liveOf(row);
      const base = { slug: row.slug, status: row.status, _rev: row.rev, hasUnpublishedChanges: !isInSync(row) };
      if (args.format === "markdown") {
        const resolved = { title: content.title, seo: resolveSeo(content.seo, ctx.factMap), sections: resolveSections(content.sections, ctx.factMap) };
        return { content: { ...base, markdown: pageToMarkdown(resolved, ctx.manifest.sections, origin) } };
      }
      return { content: { ...base, ...content } };
    }
    case "section": {
      const row = await getPage(env, need(args.slug, "slug"));
      const { sections } = args.draft === false ? liveOf(row) : draftOf(row);
      const index = sections.findIndex((section) => section.id === need(args.id, "id"));
      if (index === -1) throw notFound(`The section "${args.id}"`);
      return { content: { slug: row.slug, _rev: row.rev, path: `/sections/${index}`, section: sections[index] } };
    }
    case "facts": {
      const [ctx, refs] = await Promise.all([loadContext(env), factRefs(env)]);
      return { content: { facts: toFactRecords(ctx, refs) } };
    }
    case "theme":
      return { content: { ...themeState(await loadContext(env)) } };
    case "schema": {
      const { manifest } = await loadContext(env);
      if (!args.id) return { content: { sections: manifest.sections.map(({ type, label, description }) => ({ type, label, description })), hint: "Pass a section type as id to get its fields." } };
      const schema = manifest.sections.find((section) => section.type === args.id);
      if (!schema) throw notFound(`The section type "${args.id}"`);
      return { content: { schema } };
    }
    case "media": {
      const { assets, totalBytes } = await listMedia(env, limit);
      return { content: { totalBytes, assets: assets.map(({ id, url, alt, width, height, filename, usedIn }) => ({ id, url, alt, width, height, filename, usedIn })) } };
    }
    case "blog": {
      const posts = await listPosts(env);
      return { content: { total: posts.length, posts: posts.slice(0, limit).map(({ slug, title, excerpt, status, _rev, seoScore, updatedAt }) => ({ slug, title, excerpt, status, _rev, seoScore, updatedAt })) } };
    }
    case "post": {
      const post = toPost(await getPost(env, need(args.slug, "slug")));
      return { content: args.format === "markdown" ? { slug: post.slug, _rev: post._rev, status: post.status, markdown: postToMarkdown(post) } : { ...post } };
    }
    case "modules":
      return { content: { modules: (await listModules(env)).map(({ slug, label, enabled, builtIn, recordCount, fields }) => ({ slug, label, enabled, builtIn, recordCount, fields })) } };
    case "records": {
      const { slug } = await getCustomModule(env, need(args.slug, "slug"));
      if (!args.id) return { content: { ...(await listRecords(env, slug, { limit, offset: 0 })) } };
      const record = await findRecord(env, slug, args.id);
      if (!record) throw notFound("The record");
      return { content: { record } };
    }
  }
}

async function verify(env: Env, args: Args<"cms_verify">): Promise<ToolReply> {
  const ctx = await loadContext(env);
  if (args.scope === "theme") {
    const contrast = checkTheme(ctx.theme.tokens);
    return { content: { passed: contrast.every((pair) => pair.pass), contrast } };
  }
  if (args.scope === "page") {
    const row = await getPage(env, need(args.slug, "slug"));
    const { report, _rev, hasUnpublishedChanges } = toDetail(row, reportFor(ctx, draftOf(row)));
    return { content: { slug: row.slug, _rev, hasUnpublishedChanges, ...report } };
  }
  const [pages, packets] = await Promise.all([env.DB.prepare("SELECT * FROM sektor_pages ORDER BY sort_order LIMIT 100").all(), env.DB.prepare(OPEN_PACKETS_SQL).all()]);
  const results = rows<Parameters<typeof draftOf>[0]>(pages).map((row) => {
    const { score, passed, checks } = reportFor(ctx, draftOf(row));
    return { slug: row.slug, score, passed, problems: checks.filter((check) => check.status !== "pass").map(({ id, status, detail, path }) => ({ id, status, detail, path })) };
  });
  const contrast = checkTheme(ctx.theme.tokens).filter((pair) => !pair.pass);
  const alerts = rows<Parameters<typeof toPacket>[0]>(packets).map(toPacket);
  return { content: { passed: results.every((page) => page.passed) && contrast.length === 0 && alerts.length === 0, pages: results, contrast, alerts: alerts.map(({ id, title, count }) => ({ id, title, count })) } };
}

async function memory(env: Env, args: Args<"cms_memory">, author: string): Promise<ToolReply> {
  const limit = args.limit ?? 20;
  switch (args.action) {
    case "query": {
      const { results } = await env.DB.prepare(`SELECT id, topic, decision, author, created_at AS createdAt FROM sektor_memory_decisions
        WHERE (?1 = '' OR instr(lower(topic || ' ' || decision), ?1)) AND (?2 IS NULL OR topic = ?2) ORDER BY created_at DESC LIMIT ?3`)
        .bind((args.query ?? "").trim().toLowerCase(), args.key ?? null, limit).all();
      return { content: { decisions: results } };
    }
    case "write_decision": {
      const topic = need(args.key, "key");
      const decision = validate(z.string().min(1).max(2000), args.value);
      const id = newId("dec");
      await env.DB.prepare("INSERT INTO sektor_memory_decisions (id, topic, decision, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5)").bind(id, topic, decision, author, now()).run();
      return { content: { id, saved: true }, target: `decision:${id}` };
    }
    case "forget": {
      const id = need(args.id, "id");
      const result = await env.DB.prepare("DELETE FROM sektor_memory_decisions WHERE id = ?1").bind(id).run();
      if (!result.meta.changes) throw notFound("The decision");
      return { content: { forgotten: true }, target: `decision:${id}` };
    }
    case "update_fact": {
      const key = validate(keySchema, need(args.key, "key"));
      const value = validate(factValueSchema, args.value);
      const ctx = await loadContext(env);
      const next = factsDoc(ctx);
      const known = next[key];
      next[key] = known ? { ...known, value } : { label: key, type: typeof value === "string" ? "text" : typeof value === "number" ? "number" : "boolean", value };
      const result = await writeFacts(env, ctx, next, { label: `Fact ${key}`, author });
      if (result.affectedPages.length) await rescorePages(env, result.ctx, result.affectedPages);
      return { content: { key, value, affectedPages: result.affectedPages, snapshotId: result.snapshotId }, saved: result.saved, target: "facts" };
    }
    case "branch_list":
      return { content: { branches: await listBranches(env) } };
    case "branch_create": {
      const slug = validate(slugSchema, need(args.key, "key"));
      if (!args.pages?.length) throw new ApiException("BAD_REQUEST", '"pages" must list at least one page.');
      const label = typeof args.value === "string" && args.value ? args.value.slice(0, 80) : slug;
      return { content: { branch: await createBranch(env, { slug, label, pages: args.pages }) }, target: `branch:${slug}` };
    }
    case "branch_merge": {
      const slug = need(args.key, "key");
      return { content: { merged: true, pages: await mergeBranch(env, slug, args.strategy, author) }, target: `branch:${slug}` };
    }
    case "branch_discard": {
      const slug = need(args.key, "key");
      await discardBranch(env, slug);
      return { content: { discarded: true }, target: `branch:${slug}` };
    }
    case "flight_sessions":
      return { content: { snapshots: (await listSnapshots(env, limit)).map(({ ops: _ops, reverseOps: _reverse, changes, ...rest }) => ({ ...rest, changes: changes.map(({ label, kind }) => ({ label, kind })) })) } };
    case "flight_rollback": {
      const { id, target, rolledBackAt } = await rollbackSnapshot(env, need(args.id, "id"), author);
      return { content: { id, target, rolledBackAt }, target };
    }
    case "sentinel_list": {
      const { results } = await env.DB.prepare(OPEN_PACKETS_SQL).all<Parameters<typeof toPacket>[0]>();
      return { content: { alerts: results.slice(0, limit).map(toPacket) } };
    }
    case "module_config": {
      const module = await getModule(env, need(args.key, "key"));
      if (args.value === undefined) return { content: { slug: module.slug, config: module.config } };
      const config = validate(z.record(z.string(), z.unknown()), args.value);
      await setModuleConfig(env, module.slug, config);
      return { content: { slug: module.slug, config }, target: `module:${module.slug}` };
    }
  }
}

async function callTool(c: AppContext, name: McpToolName, raw: unknown, principal: Principal): Promise<ToolReply> {
  const { env } = c;
  switch (name) {
    case "site_brief": {
      const args = validate(mcpInputs.site_brief, raw);
      const ctx = await loadContext(env);
      const brief = await siteBrief(env, ctx, args.refresh);
      return { content: { brief, tokens: estimateTokens(brief), budget: BRIEF_TOKEN_BUDGET } };
    }
    case "cms_read":
      return read(env, validate(mcpInputs.cms_read, raw), new URL(c.req.url).origin);
    case "cms_patch": {
      const { result, saved, target } = await cmsPatch(env, validate(mcpInputs.cms_patch, raw), principal.label);
      return { content: { ...result }, saved, target };
    }
    case "cms_verify":
      return verify(env, validate(mcpInputs.cms_verify, raw));
    case "cms_memory":
      return memory(env, validate(mcpInputs.cms_memory, raw), principal.label);
  }
}

type Id = string | number | null;
const JSON_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const result = (c: AppContext, id: Id, value: unknown) => c.json({ jsonrpc: "2.0", id, result: value }, 200, JSON_HEADERS);
const failure = (c: AppContext, id: Id, code: number, message: string, status: 200 | 400 = 200) => c.json({ jsonrpc: "2.0", id, error: { code, message } }, status, JSON_HEADERS);

const toolCallSchema = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).optional() });

async function handleToolCall(c: AppContext, id: Id, params: unknown, principal: Principal): Promise<Response> {
  const call = toolCallSchema.safeParse(params);
  if (!call.success) return failure(c, id, -32602, "tools/call needs a tool name and an arguments object.");
  const name = MCP_TOOLS.find((tool) => tool === call.data.name);
  if (!name) return failure(c, id, -32602, `Unknown tool. Available: ${MCP_TOOLS.join(", ")}.`);
  const args = call.data.arguments ?? {};
  const started = Date.now();
  let answer: ToolReply = { content: {} };
  let status = 200;
  let isError = false;
  try {
    answer = await callTool(c, name, args, principal);
  } catch (error) {
    const problem = toApiException(error);
    status = problem.status;
    isError = true;
    answer = { content: { error: problem.toJSON() } };
  }
  const action = typeof args.action === "string" && mcpInputs.cms_memory.shape.action.safeParse(args.action).success ? `${name}.${args.action}` : name;
  const entry = { kind: "mcp", key: name, count: 1, samples: [Date.now() - started], tokens: answer.saved ?? 0 };
  defer(c, Promise.all([writeAudit(c.env, principal, { action, target: answer.target ?? "site", keys: args }, status), telemetryStatement(c.env, [entry]).run()]));
  return result(c, id, { content: [{ type: "text", text: JSON.stringify(answer.content) }], structuredContent: answer.content, ...(isError ? { isError: true } : {}) });
}

async function handle(c: AppContext): Promise<Response> {
  let principal: Principal;
  try {
    principal = await authenticate(c, "mcp:tools:sektor");
    if (principal.role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot use the agent tools.");
  } catch (error) {
    const problem = toApiException(error);
    if (problem.status === 401) c.header("WWW-Authenticate", 'Bearer realm="sektor"');
    return errorResponse(c, problem);
  }
  let message: unknown;
  try {
    message = await readJson(c.req.raw, BODY_LIMIT);
  } catch (error) {
    const problem = toApiException(error);
    return problem.code === "TOO_LARGE" ? errorResponse(c, problem) : failure(c, null, -32700, "Parse error", 400);
  }
  if (!isPlainObject(message) || message.jsonrpc !== "2.0") return failure(c, null, -32600, "Send one JSON-RPC 2.0 message per request.", 400);
  const { id, method, params } = message;
  // Responses from the client carry no method; notifications carry no id. Neither gets a body.
  if (typeof method !== "string") return "result" in message || "error" in message ? c.body(null, 202) : failure(c, null, -32600, "The message has no method.", 400);
  if (id === undefined) return c.body(null, 202);
  if (typeof id !== "string" && typeof id !== "number") return failure(c, null, -32600, "The id must be a string or a number.", 400);
  const version = c.req.header("MCP-Protocol-Version");
  if (version && method !== "initialize" && !PROTOCOLS.includes(version)) return failure(c, id, -32600, `Unsupported protocol version. Supported: ${PROTOCOLS.join(", ")}.`, 400);

  switch (method) {
    case "initialize": {
      const wanted = isPlainObject(params) ? params.protocolVersion : undefined;
      return result(c, id, {
        protocolVersion: typeof wanted === "string" && PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "sektor", title: "Sektor", version: APP_VERSION },
        instructions: "Start with site_brief. Read before you patch, send the _rev you read, and finish with cms_verify.",
      });
    }
    case "ping":
      return result(c, id, {});
    case "tools/list":
      return result(c, id, { tools: TOOL_DEFINITIONS });
    case "tools/call":
      return handleToolCall(c, id, params, principal);
    default:
      return failure(c, id, -32601, "Method not found");
  }
}

export function registerMcp(app: Hono<AppEnv>): void {
  app.post("/mcp", handle);
  app.on(["GET", "DELETE", "PUT", "PATCH"], "/mcp", (c) => c.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Use POST." } }, 405, { ...JSON_HEADERS, Allow: "POST" }));
}
