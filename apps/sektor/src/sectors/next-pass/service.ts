/**
 * Next Pass service: the shared next-version backlog. Used by the REST routes, the Operator `backlog` tool and the
 * `/mcp` cms_memory backlog actions, so all three share one set of rules (canDo) and one secret filter.
 */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import {
  canDo, compareSemver, npPatchSchema, npSubmitSchema, principalUserId, redactSecrets, APP_VERSION,
  type NpBoard, type NpComment, type NpItem, type NpOrigin, type NpPlan, type NpStatus,
} from "@sektor/core";
import type { z } from "zod";
import { newId, now, parse, rows } from "../../server/db";
import { ApiException, notFound, type Principal } from "../../server/http";
import { kbRef, queueStatement } from "../../server/kb/queue";
import { searchKnowledge } from "../../server/kb/search";
import { assertNoSecret } from "../../server/memory";

export const NP_SLUG = "next-pass";

interface ItemRow {
  id: string; seq: number; kind: NpItem["kind"]; title: string; body: string; area: string; severity: NpItem["severity"]; status: NpStatus; rank: number;
  target_version: string; votes: number; evidence: string; proposed_fix: string; origin: NpOrigin; untrusted: number; duplicate_of: string | null;
  author_id: string; author_kind: string; rev: number; created_at: string; updated_at: string; author_name: string | null; comment_count: number; voted: number;
}

const ITEM_SELECT = `SELECT i.*, COALESCE(u.name, CASE WHEN i.author_kind = 'sentinel' THEN 'Sentinel' ELSE 'Outside agent' END) AS author_name,
  (SELECT COUNT(*) FROM sektor_np_comments c WHERE c.item_id = i.id AND c.private = 0) AS comment_count,
  EXISTS (SELECT 1 FROM sektor_np_votes v WHERE v.item_id = i.id AND v.user_id = ?1) AS voted
  FROM sektor_np_items i LEFT JOIN sektor_users u ON u.id = i.author_id`;

const toItem = (row: ItemRow): NpItem => ({
  id: row.id, kind: row.kind, title: row.title, body: row.body, area: row.area, severity: row.severity, status: row.status, rank: row.rank,
  targetVersion: row.target_version, votes: row.votes, voted: row.voted === 1, evidence: parse(row.evidence), proposedFix: row.proposed_fix,
  origin: row.origin, untrusted: row.untrusted === 1, duplicateOf: row.duplicate_of, authorId: row.author_id, authorName: row.author_name ?? "Someone",
  commentCount: row.comment_count, rev: row.rev, createdAt: row.created_at, updatedAt: row.updated_at,
});

const must = (decision: { ok: boolean; reason?: string }) => {
  if (!decision.ok) throw new ApiException("FORBIDDEN", decision.reason ?? "Not allowed.");
};
const actorId = (p: Principal) => principalUserId(p) ?? p.id;

export async function getItem(env: Env, principal: Principal, id: string): Promise<NpItem> {
  const row = await env.DB.prepare(`${ITEM_SELECT} WHERE i.id = ?2`).bind(actorId(principal), id).first<ItemRow>();
  if (!row) throw notFound(`The item ${id}`);
  return toItem(row);
}

export async function loadBoard(env: Env, principal: Principal, filter: { status?: string } = {}): Promise<NpBoard> {
  must(canDo(principal, "np.read"));
  const where = filter.status && /^[a-z_]+$/.test(filter.status) ? "WHERE i.status = ?2" : "";
  const stmt = env.DB.prepare(`${ITEM_SELECT} ${where} ORDER BY CASE i.status WHEN 'accepted' THEN 0 WHEN 'in_brief' THEN 1 WHEN 'triaged' THEN 2 WHEN 'new' THEN 3 ELSE 4 END, i.rank, i.created_at DESC LIMIT 500`);
  const result = await (where ? stmt.bind(actorId(principal), filter.status) : stmt.bind(actorId(principal))).all<ItemRow>();
  const items = rows<ItemRow>(result).map(toItem);
  const targetVersions = [...new Set(items.map((item) => item.targetVersion).filter(Boolean))].sort(compareSemver);
  return { items, canReview: canDo(principal, "np.triage").ok, canMaintain: canDo(principal, "np.export_brief").ok, targetVersions };
}

/** Three most similar open items, for "add to this one instead". */
export async function similarItems(env: Env, principal: Principal, text: string, excludeId?: string): Promise<Pick<NpItem, "id" | "title" | "status">[]> {
  if (!text.trim()) return [];
  const { hits } = await searchKnowledge(env, principal, { query: text.slice(0, 400), sources: ["np"], k: 6 });
  const ids = [...new Set(hits.map((hit) => hit.sourceId))].filter((id) => id !== excludeId);
  if (ids.length === 0) return [];
  const result = await env.DB.prepare("SELECT id, title, status FROM sektor_np_items WHERE id IN (SELECT value FROM json_each(?1)) AND status NOT IN ('shipped', 'declined', 'duplicate')")
    .bind(JSON.stringify(ids)).all<{ id: string; title: string; status: NpStatus }>();
  const byId = new Map(rows<{ id: string; title: string; status: NpStatus }>(result).map((row) => [row.id, row]));
  return ids.map((id) => byId.get(id)).filter((row): row is { id: string; title: string; status: NpStatus } => Boolean(row)).slice(0, 3);
}

const DAILY_SUBMIT_LIMIT = 20;

export async function submitItem(env: Env, principal: Principal, raw: z.input<typeof npSubmitSchema>, forcedOrigin?: NpOrigin): Promise<{ item: NpItem; similar: Pick<NpItem, "id" | "title" | "status">[] }> {
  const input = npSubmitSchema.parse(raw);
  const decision = canDo(principal, "np.submit", { tainted: principal.tainted });
  must(decision);
  assertNoSecret(input.title, input.body, input.proposedFix, input.evidence.note);
  const author = actorId(principal);
  const today = new Date().toISOString().slice(0, 10);
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM sektor_np_items WHERE author_id = ?1 AND created_at >= ?2").bind(author, today).first<{ n: number }>();
  if ((count?.n ?? 0) >= DAILY_SUBMIT_LIMIT && principal.role !== "owner") throw new ApiException("RATE_LIMITED", `You can file ${DAILY_SUBMIT_LIMIT} items a day. Add to an existing one instead.`);
  const origin: NpOrigin = forcedOrigin ?? (principal.actor === "agent" ? "in-app-agent" : principal.kind === "token" ? "external-agent" : input.origin ?? "human");
  // Viewers, outside agents and pasted text are marked untrusted: the agent treats them as data and every write in a
  // turn that saw them needs approval.
  // A tainted agent turn (it read untrusted text) files untrusted items too, so injected text is never laundered.
  const untrusted = origin === "external-agent" || origin === "external-paste" || principal.role === "viewer" || principal.kind === "token" || Boolean(principal.tainted) || decision.needsApproval ? 1 : 0;
  const evidence = { ...input.evidence, consoleErrors: input.evidence.consoleErrors?.map(redactSecrets) };
  const at = now();
  const id = newId("npx");
  const inserted = await env.DB.prepare(`INSERT INTO sektor_np_items (id, seq, kind, title, body, area, severity, status, rank, target_version, votes, evidence, proposed_fix, origin, untrusted, author_id, author_kind, rev, created_at, updated_at)
    SELECT 'NP-' || printf('%04d', COALESCE(MAX(seq), 0) + 1), COALESCE(MAX(seq), 0) + 1, ?2, ?3, ?4, ?5, ?6, 'new', 0, '', 0, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, ?13 FROM sektor_np_items
    RETURNING id`)
    .bind(id, input.kind, input.title, input.body, input.area, input.severity, JSON.stringify(evidence), input.proposedFix, origin, untrusted, author,
      principal.actor === "agent" ? "agent" : principal.kind === "token" ? "token" : "user", at).first<{ id: string }>();
  if (!inserted) throw new ApiException("INTERNAL", "The item could not be saved.");
  await queueStatement(env, kbRef("np", inserted.id)).run();
  const item = await getItem(env, principal, inserted.id);
  const similar = await similarItems(env, principal, `${input.title} ${input.body}`, item.id);
  return { item, similar };
}

export async function patchItem(env: Env, principal: Principal, id: string, raw: z.infer<typeof npPatchSchema>): Promise<NpItem> {
  const current = await getItem(env, principal, id);
  const isAuthor = current.authorId === actorId(principal) && principal.actor !== "agent";
  const reviewFields = raw.status !== undefined || raw.targetVersion !== undefined || raw.duplicateOf !== undefined || raw.severity !== undefined;
  if (reviewFields) must(canDo(principal, "np.triage"));
  else if (!isAuthor) must(canDo(principal, "np.triage"));
  if (raw.status === "shipped") must(canDo(principal, "np.mark_shipped"));
  if (raw.status === "in_brief") throw new ApiException("BAD_REQUEST", "Items move to in_brief when a maintainer exports a brief.");
  assertNoSecret(raw.title, raw.body, raw.proposedFix);
  const sets: string[] = [];
  const values: unknown[] = [id, raw._rev];
  const set = (col: string, value: unknown) => { values.push(value); sets.push(`${col} = ?${values.length}`); };
  if (raw.status !== undefined) set("status", raw.status);
  if (raw.severity !== undefined) set("severity", raw.severity);
  if (raw.area !== undefined) set("area", raw.area);
  if (raw.kind !== undefined) set("kind", raw.kind);
  if (raw.targetVersion !== undefined) set("target_version", raw.targetVersion);
  if (raw.duplicateOf !== undefined) {
    if (raw.duplicateOf === id) throw new ApiException("BAD_REQUEST", "An item cannot duplicate itself.");
    set("duplicate_of", raw.duplicateOf);
    if (raw.duplicateOf && raw.status === undefined) set("status", "duplicate");
  }
  if (raw.title !== undefined) set("title", raw.title);
  if (raw.body !== undefined) set("body", raw.body);
  if (raw.proposedFix !== undefined) set("proposed_fix", raw.proposedFix);
  if (raw.status === "accepted" && current.status !== "accepted") {
    // New accepted items go to the end of their target version's ranking.
    values.push(raw.targetVersion ?? current.targetVersion);
    sets.push(`rank = COALESCE((SELECT MAX(rank) FROM sektor_np_items WHERE status = 'accepted' AND target_version = ?${values.length}), 0) + 1`);
  }
  if (!sets.length) return current;
  values.push(now());
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(`UPDATE sektor_np_items SET ${sets.join(", ")}, rev = rev + 1, updated_at = ?${values.length} WHERE id = ?1 AND rev = ?2`).bind(...values),
    queueStatement(env, kbRef("np", id)),
  ];
  const [result] = await env.DB.batch(statements);
  if (!result?.meta.changes) throw new ApiException("REV_CONFLICT", "Someone changed this item. Reload and try again.");
  return getItem(env, principal, id);
}

/** Moves an accepted item between two neighbours by giving it the midpoint rank: one row written. */
export async function rankItem(env: Env, principal: Principal, id: string, beforeId?: string | null, afterId?: string | null): Promise<NpItem> {
  must(canDo(principal, "np.rank"));
  const neighbours = await env.DB.prepare("SELECT id, rank FROM sektor_np_items WHERE id IN (?1, ?2)").bind(beforeId ?? "", afterId ?? "").all<{ id: string; rank: number }>();
  const map = new Map(rows<{ id: string; rank: number }>(neighbours).map((row) => [row.id, row.rank]));
  const above = afterId ? map.get(afterId) : undefined;
  const below = beforeId ? map.get(beforeId) : undefined;
  const rank = above !== undefined && below !== undefined ? (above + below) / 2 : above !== undefined ? above + 1 : below !== undefined ? below - 1 : 0;
  await env.DB.prepare("UPDATE sektor_np_items SET rank = ?2, rev = rev + 1, updated_at = ?3 WHERE id = ?1").bind(id, rank, now()).run();
  return getItem(env, principal, id);
}

export async function voteItem(env: Env, principal: Principal, id: string): Promise<NpItem> {
  must(canDo(principal, "np.vote", { tainted: principal.tainted }));
  await getItem(env, principal, id);
  const user = actorId(principal);
  const had = await env.DB.prepare("SELECT 1 AS found FROM sektor_np_votes WHERE item_id = ?1 AND user_id = ?2").bind(id, user).first();
  await env.DB.batch(had
    ? [env.DB.prepare("DELETE FROM sektor_np_votes WHERE item_id = ?1 AND user_id = ?2").bind(id, user), env.DB.prepare("UPDATE sektor_np_items SET votes = MAX(0, votes - 1) WHERE id = ?1").bind(id)]
    : [env.DB.prepare("INSERT INTO sektor_np_votes (item_id, user_id, created_at) VALUES (?1, ?2, ?3)").bind(id, user, now()), env.DB.prepare("UPDATE sektor_np_items SET votes = votes + 1 WHERE id = ?1").bind(id)]);
  return getItem(env, principal, id);
}

export async function listComments(env: Env, principal: Principal, item: NpItem): Promise<NpComment[]> {
  const seePrivate = canDo(principal, "np.comment_private_read", { authorId: item.authorId }).ok;
  const result = await env.DB.prepare(`SELECT c.*, COALESCE(u.name, 'Outside agent') AS author_name FROM sektor_np_comments c LEFT JOIN sektor_users u ON u.id = c.author_id
    WHERE c.item_id = ?1 ${seePrivate ? "" : "AND (c.private = 0 OR c.author_id = ?2)"} ORDER BY c.created_at LIMIT 200`)
    .bind(...(seePrivate ? [item.id] : [item.id, actorId(principal)])).all<{ id: string; item_id: string; author_id: string; author_name: string; body: string; private: number; created_at: string; untrusted: number }>();
  return result.results.map((row) => ({ id: row.id, itemId: row.item_id, authorId: row.author_id, authorName: row.author_name, body: row.body, private: row.private === 1, createdAt: row.created_at, untrusted: row.untrusted === 1 }));
}

export async function addComment(env: Env, principal: Principal, id: string, body: string, isPrivate = false): Promise<NpComment> {
  const decision = canDo(principal, "np.comment", { tainted: principal.tainted });
  must(decision);
  if (isPrivate) must(canDo(principal, "np.comment_private_read"));
  const untrusted = principal.role === "viewer" || principal.kind === "token" || Boolean(principal.tainted) || decision.needsApproval ? 1 : 0;
  assertNoSecret(body);
  await getItem(env, principal, id);
  const commentId = newId("npc");
  const at = now();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sektor_np_comments (id, item_id, author_id, body, private, created_at, untrusted) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)").bind(commentId, id, actorId(principal), body, isPrivate ? 1 : 0, at, untrusted),
    env.DB.prepare("UPDATE sektor_np_items SET updated_at = ?2 WHERE id = ?1").bind(id, at),
    queueStatement(env, kbRef("np", id)),
  ]);
  return { id: commentId, itemId: id, authorId: actorId(principal), authorName: principal.label, body, private: isPrivate, createdAt: at, untrusted: untrusted === 1 };
}

/* ---------------- plans ---------------- */

interface PlanRow { target_version: string; body: string; rev: number; updated_by: string; updated_at: string; proposal: string | null }
const toPlan = (row: PlanRow | null, version: string): NpPlan => row
  ? { targetVersion: row.target_version, body: row.body, rev: row.rev, updatedBy: row.updated_by, updatedAt: row.updated_at, proposal: row.proposal ? parse(row.proposal) : null }
  : { targetVersion: version, body: "", rev: 0, updatedBy: "", updatedAt: "", proposal: null };

export async function getPlan(env: Env, version: string): Promise<NpPlan> {
  return toPlan(await env.DB.prepare("SELECT * FROM sektor_np_plans WHERE target_version = ?1").bind(version).first<PlanRow>(), version);
}

export async function savePlan(env: Env, principal: Principal, version: string, body: string, rev: number): Promise<NpPlan> {
  must(canDo(principal, "np.edit_plan"));
  assertNoSecret(body);
  const at = now();
  const current = await env.DB.prepare("SELECT rev FROM sektor_np_plans WHERE target_version = ?1").bind(version).first<{ rev: number }>();
  if ((current?.rev ?? 0) !== rev) throw new ApiException("REV_CONFLICT", "Someone changed this plan. Reload and try again.");
  const next = rev + 1;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO sektor_np_plans (target_version, body, rev, updated_by, updated_at, proposal) VALUES (?1, ?2, ?3, ?4, ?5, NULL)
      ON CONFLICT (target_version) DO UPDATE SET body = excluded.body, rev = excluded.rev, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .bind(version, body, next, principal.label, at),
    env.DB.prepare("INSERT INTO sektor_np_plan_revisions (target_version, rev, body, updated_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5)").bind(version, next, body, principal.label, at),
  ]);
  return getPlan(env, version);
}

/** The agent (or anyone) proposes a whole new plan body; a reviewer accepts or rejects it, like Operator plan approval. */
export async function proposePlan(env: Env, principal: Principal, version: string, body: string, summary: string): Promise<NpPlan> {
  must(canDo(principal, "np.propose_plan", { tainted: principal.tainted }));
  assertNoSecret(body, summary);
  const proposal = JSON.stringify({ body, summary, by: principal.actor === "agent" ? `${principal.label}'s agent` : principal.label, at: now() });
  await env.DB.prepare(`INSERT INTO sektor_np_plans (target_version, body, rev, updated_by, updated_at, proposal) VALUES (?1, '', 0, ?2, ?3, ?4)
    ON CONFLICT (target_version) DO UPDATE SET proposal = excluded.proposal`).bind(version, principal.label, now(), proposal).run();
  return getPlan(env, version);
}

export async function decidePlan(env: Env, principal: Principal, version: string, accept: boolean): Promise<NpPlan> {
  must(canDo(principal, "np.edit_plan"));
  const plan = await getPlan(env, version);
  if (!plan.proposal) throw new ApiException("CONFLICT", "There is no proposed edit to decide on.");
  if (accept) await savePlan(env, principal, version, plan.proposal.body, plan.rev);
  await env.DB.prepare("UPDATE sektor_np_plans SET proposal = NULL WHERE target_version = ?1").bind(version).run();
  return getPlan(env, version);
}

/* ---------------- sentinel bridge ---------------- */

/** Open Sentinel repair packets appear in the Inbox once, as `sentinel` items linked to their packet. */
export async function syncSentinel(env: Env): Promise<number> {
  const packets = await env.DB.prepare(`SELECT p.id, p.title, p.brief, p.kind, p.path, p.count FROM sektor_repair_packets p WHERE p.status = 'open'
    AND NOT EXISTS (SELECT 1 FROM sektor_np_items i WHERE i.origin = 'sentinel' AND json_extract(i.evidence, '$.packetId') = p.id) LIMIT 20`)
    .all<{ id: string; title: string; brief: string; kind: string; path: string; count: number }>();
  const list = rows<{ id: string; title: string; brief: string; kind: string; path: string; count: number }>(packets);
  for (const packet of list) {
    const at = now();
    const row = await env.DB.prepare(`INSERT INTO sektor_np_items (id, seq, kind, title, body, area, severity, status, rank, target_version, votes, evidence, proposed_fix, origin, untrusted, author_id, author_kind, rev, created_at, updated_at)
      SELECT 'NP-' || printf('%04d', COALESCE(MAX(seq), 0) + 1), COALESCE(MAX(seq), 0) + 1, 'bug', ?1, ?2, ?3, ?4, 'new', 0, '', 0, ?5, '', 'sentinel', 0, 'sentinel', 'sentinel', 1, ?6, ?6 FROM sektor_np_items RETURNING id`)
      .bind(packet.title.slice(0, 140), redactSecrets(packet.brief).slice(0, 4000), packet.path.slice(0, 80), packet.count >= 10 ? "high" : "medium",
        JSON.stringify({ packetId: packet.id, route: packet.path, note: `${packet.kind}, seen ${packet.count} times` }), at).first<{ id: string }>();
    if (row) await queueStatement(env, kbRef("np", row.id)).run();
  }
  return list.length;
}

export const appVersionNewerOrEqual = (target: string) => Boolean(target) && compareSemver(APP_VERSION, target) >= 0;
