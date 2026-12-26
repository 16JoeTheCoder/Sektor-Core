/**
 * Tier 2 Code Sector: Next Pass, the shared next-version backlog. Anyone in the admin files friction and fixes; reviewers
 * triage and rank; maintainers export a coding-agent brief. Every route answers 404 while the Sector is not installed.
 */
import type { Hono, MiddlewareHandler } from "hono";
import {
  canDo, compareSemver, defineCodeSectorServer, npBriefCreateSchema, npCommentSchema, npPatchSchema, npPlanProposalSchema, npPlanSchema, npRankSchema,
  npSubmitSchema, type NpBrief,
} from "@sektor/core";
import { z } from "zod";
import { connectionMode } from "../../server/connection";
import { newId, now, parse, rows } from "../../server/db";
import { ApiException, notFound, readBody, reply, type AppEnv } from "../../server/http";
import { kbRef, queueStatement } from "../../server/kb/queue";
import { commitRepo, repoConfig, searchRepo } from "../../server/repo";
import type { CodeSectorServerHelpers } from "../../server/sectors";
import { buildBrief } from "./brief";
import {
  addComment, decidePlan, getItem, getPlan, listComments, loadBoard, NP_SLUG, patchItem, proposePlan, rankItem, savePlan, similarItems, submitItem, syncSentinel, voteItem,
} from "./service";

const BASE = "/api/next-pass";
const ID = "/:id{NP-\\d{4,}}";
const VERSION = "/:version{\\d+\\.\\d+\\.\\d+}";
const MAX_SCREENSHOT = 1024 * 1024;

interface BriefRow { id: string; target_version: string; item_ids: string; body: string; status: "draft" | "exported"; created_by: string; created_at: string; exported_at: string | null; committed_path: string | null }
const toBrief = (row: BriefRow): NpBrief => ({
  id: row.id, targetVersion: row.target_version, itemIds: parse(row.item_ids), body: row.body, status: row.status, createdBy: row.created_by, createdAt: row.created_at,
  exportedAt: row.exported_at, committedPath: row.committed_path,
});

export const nextPassCodeSector = defineCodeSectorServer<Hono<AppEnv>, CodeSectorServerHelpers>({
  slug: NP_SLUG,
  tier: "code",
  description: "The shared next-version backlog: friction, proposed fixes, review, ranking and a coding-agent brief.",
  registerRoutes(app, helpers) {
    const active: MiddlewareHandler<AppEnv> = async (c, next) => {
      if (!(await helpers.getActiveSector(c.env, NP_SLUG))) throw notFound("The next-pass sector");
      await next();
    };
    const guard = [helpers.requireAuth, helpers.audited, active] as const;

    app.get(`${BASE}/board`, ...guard, async (c) => {
      await syncSentinel(c.env).catch(() => 0);
      return reply(c, "GET /api/next-pass/board", await loadBoard(c.env, c.get("principal"), { status: c.req.query("status") }));
    });

    app.get(`${BASE}/items${ID}`, ...guard, async (c) => {
      const principal = c.get("principal");
      const item = await getItem(c.env, principal, c.req.param("id"));
      return reply(c, "GET /api/next-pass/items/:id", { item, comments: await listComments(c.env, principal, item) });
    });

    app.post(`${BASE}/items`, ...guard, async (c) => {
      const body = await readBody(c, npSubmitSchema, 64 * 1024);
      const result = await submitItem(c.env, c.get("principal"), body);
      c.set("audit", { action: "np.submit", target: `np:${result.item.id}`, keys: { kind: body.kind } });
      return reply(c, "POST /api/next-pass/items", result, 201);
    });

    app.post(`${BASE}/similar`, ...guard, async (c) => {
      const body = await readBody(c, z.strictObject({ title: z.string().max(200), body: z.string().max(4000).optional() }), 8192);
      return reply(c, "POST /api/next-pass/similar", await similarItems(c.env, c.get("principal"), `${body.title} ${body.body ?? ""}`));
    });

    app.patch(`${BASE}/items${ID}`, ...guard, async (c) => {
      const body = await readBody(c, npPatchSchema, 32 * 1024);
      const item = await patchItem(c.env, c.get("principal"), c.req.param("id"), body);
      c.set("audit", { action: "np.update", target: `np:${item.id}`, keys: body });
      return reply(c, "PATCH /api/next-pass/items/:id", item);
    });

    app.post(`${BASE}/items${ID}/rank`, ...guard, async (c) => {
      const body = await readBody(c, npRankSchema, 1024);
      const item = await rankItem(c.env, c.get("principal"), c.req.param("id"), body.beforeId, body.afterId);
      return reply(c, "POST /api/next-pass/items/:id/rank", item);
    });

    app.post(`${BASE}/items${ID}/vote`, ...guard, async (c) => reply(c, "POST /api/next-pass/items/:id/vote", await voteItem(c.env, c.get("principal"), c.req.param("id"))));

    app.post(`${BASE}/items${ID}/comments`, ...guard, async (c) => {
      const body = await readBody(c, npCommentSchema, 16 * 1024);
      return reply(c, "POST /api/next-pass/items/:id/comments", await addComment(c.env, c.get("principal"), c.req.param("id"), body.body, body.private), 201);
    });

    app.post(`${BASE}/items${ID}/ship`, ...guard, async (c) => {
      const principal = c.get("principal");
      const decision = canDo(principal, "np.mark_shipped");
      if (!decision.ok) throw new ApiException("FORBIDDEN", decision.reason ?? "Not allowed.");
      const item = await getItem(c.env, principal, c.req.param("id"));
      await c.env.DB.batch([
        c.env.DB.prepare("UPDATE sektor_np_items SET status = 'shipped', rev = rev + 1, updated_at = ?2 WHERE id = ?1").bind(item.id, now()),
        queueStatement(c.env, kbRef("np", item.id)),
      ]);
      c.set("audit", { action: "np.ship", target: `np:${item.id}` });
      return reply(c, "POST /api/next-pass/items/:id/ship", await getItem(c.env, principal, item.id));
    });

    /** Screenshots: images only, 1 MB max, 10 a day per person, signed-in users only. Never on sensitive screens (client). */
    app.post(`${BASE}/evidence`, ...guard, async (c) => {
      const principal = c.get("principal");
      const decision = canDo(principal, "np.upload_evidence");
      if (!decision.ok) throw new ApiException("FORBIDDEN", decision.reason ?? "Not allowed.");
      const type = c.req.header("Content-Type") ?? "";
      if (!/^image\/(?:webp|png|jpeg)$/.test(type)) throw new ApiException("UNSUPPORTED_MEDIA", "Screenshots must be WebP, PNG or JPEG.");
      const bytes = await c.req.arrayBuffer();
      if (bytes.byteLength > MAX_SCREENSHOT) throw new ApiException("TOO_LARGE", "Screenshots can be up to 1 MB.");
      const day = new Date().toISOString().slice(0, 10);
      const listed = await c.env.MEDIA.list({ prefix: `np/${principal.id}/${day}/`, limit: 20 });
      if (listed.objects.length >= 10) throw new ApiException("RATE_LIMITED", "You can attach 10 screenshots a day.");
      const key = `np/${principal.id}/${day}/${newId("shot")}.${type.split("/")[1]}`;
      await c.env.MEDIA.put(key, bytes, { httpMetadata: { contentType: type } });
      return reply(c, "POST /api/next-pass/evidence", { key }, 201);
    });

    app.get(`${BASE}/evidence/:key{np/.+}`, ...guard, async (c) => {
      const object = await c.env.MEDIA.get(c.req.param("key"));
      if (!object) throw notFound("The screenshot");
      return new Response(object.body as ReadableStream, { headers: { "Content-Type": object.httpMetadata?.contentType ?? "image/webp", "Cache-Control": "private, max-age=3600" } });
    });

    app.get(`${BASE}/plans${VERSION}`, ...guard, async (c) => reply(c, "GET /api/next-pass/plans/:version", await getPlan(c.env, c.req.param("version"))));

    app.put(`${BASE}/plans${VERSION}`, ...guard, async (c) => {
      const body = await readBody(c, npPlanSchema, 128 * 1024);
      const plan = await savePlan(c.env, c.get("principal"), c.req.param("version"), body.body, body._rev);
      c.set("audit", { action: "np.plan", target: `np-plan:${plan.targetVersion}` });
      return reply(c, "PUT /api/next-pass/plans/:version", plan);
    });

    app.post(`${BASE}/plans${VERSION}/proposal`, ...guard, async (c) => {
      const body = await readBody(c, npPlanProposalSchema, 128 * 1024);
      return reply(c, "POST /api/next-pass/plans/:version/proposal", await proposePlan(c.env, c.get("principal"), c.req.param("version"), body.body, body.summary));
    });

    app.post(`${BASE}/plans${VERSION}/proposal/:decision{accept|reject}`, ...guard, async (c) => {
      const plan = await decidePlan(c.env, c.get("principal"), c.req.param("version"), c.req.param("decision") === "accept");
      c.set("audit", { action: `np.plan_${c.req.param("decision")}`, target: `np-plan:${plan.targetVersion}` });
      return reply(c, "POST /api/next-pass/plans/:version/proposal/:decision", plan);
    });

    app.get(`${BASE}/briefs`, ...guard, async (c) => {
      const result = await c.env.DB.prepare("SELECT * FROM sektor_np_briefs ORDER BY created_at DESC LIMIT 50").all<BriefRow>();
      return reply(c, "GET /api/next-pass/briefs", rows<BriefRow>(result).map(toBrief));
    });

    app.post(`${BASE}/briefs`, ...guard, async (c) => {
      const principal = c.get("principal");
      const decision = canDo(principal, "np.export_brief");
      if (!decision.ok) throw new ApiException("FORBIDDEN", decision.reason ?? "Not allowed.");
      const body = await readBody(c, npBriefCreateSchema, 1024);
      const board = await loadBoard(c.env, principal);
      const items = board.items.filter((item) => item.status === "accepted" && item.targetVersion === body.targetVersion).sort((a, b) => a.rank - b.rank);
      if (items.length === 0) throw new ApiException("BAD_REQUEST", `No accepted items target v${body.targetVersion} yet.`);
      const plan = await getPlan(c.env, body.targetVersion);
      const mode = await connectionMode(c.env);
      const repo = mode === "github" ? await repoConfig(c.env) : null;
      const likelyFiles: Record<string, string[]> = {};
      if (repo?.githubConfigured) {
        // Each search costs up to 7 subrequests, so only the top 3 items get likely files.
        for (const item of items.slice(0, 3)) {
          const terms = `${item.area} ${item.title}`.replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter((w) => w.length > 3).slice(0, 3).join(" ");
          if (!terms) continue;
          const found = await searchRepo(c.env, terms, "", 8).catch(() => null);
          if (found) likelyFiles[item.id] = [...new Set(found.matches.map((m) => m.path))].slice(0, 5);
        }
      }
      const site = await c.env.DB.prepare("SELECT value FROM sektor_facts WHERE key = 'siteName'").first<{ value: string }>().catch(() => null);
      const siteName = site?.value ? String(JSON.parse(site.value)) : "Sektor";
      const text = buildBrief({ targetVersion: body.targetVersion, items, plan: plan.body, repo: repo?.githubConfigured ? repo.githubRepo || null : null, likelyFiles, siteName });
      const id = newId("brf");
      const at = now();
      let committedPath: string | null = null;
      if (body.commitToRepo) {
        if (!repo?.githubConfigured) throw new ApiException("BAD_REQUEST", "Committing the brief needs the GitHub connection mode with a repository and token.");
        committedPath = `docs/next-pass/v${body.targetVersion}.md`;
        await commitRepo(c.env, { message: `docs: Next Pass brief for v${body.targetVersion}`, files: [{ path: committedPath, content: text }], target: "branch", branch: `next-pass/v${body.targetVersion}` }, principal.label);
      }
      await c.env.DB.batch([
        c.env.DB.prepare("INSERT INTO sektor_np_briefs (id, target_version, item_ids, body, status, created_by, created_at, exported_at, committed_path) VALUES (?1, ?2, ?3, ?4, 'exported', ?5, ?6, ?6, ?7)")
          .bind(id, body.targetVersion, JSON.stringify(items.map((item) => item.id)), text, principal.label, at, committedPath),
        ...items.flatMap((item) => [
          c.env.DB.prepare("UPDATE sektor_np_items SET status = 'in_brief', rev = rev + 1, updated_at = ?2 WHERE id = ?1").bind(item.id, at),
          queueStatement(c.env, kbRef("np", item.id)),
        ]),
      ]);
      c.set("audit", { action: "np.brief", target: `np-brief:${id}`, keys: { targetVersion: body.targetVersion, items: items.length } });
      const row = await c.env.DB.prepare("SELECT * FROM sektor_np_briefs WHERE id = ?1").bind(id).first<BriefRow>();
      return reply(c, "POST /api/next-pass/briefs", toBrief(row!), 201);
    });
  },
});

export const sortVersions = (versions: string[]) => [...versions].sort(compareSemver);
