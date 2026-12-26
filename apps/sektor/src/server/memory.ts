/**
 * v2.4.0 persistent memory: short, sourced notes in four scopes (org, role, user; chats keep their own summary).
 * Every read is filtered by readableScopes, every write by canDo, and every body by the secret filter.
 */
import { deleteVectors } from "./kb/index";
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import type { Hono } from "hono";
import {
  canDo, canReadScope, estimateTokens, findSecret, memoryInputSchema, memoryPatchSchema, readableScopes, scopeKeyFor,
  type MemoryIndex, type MemoryNote,
} from "@sektor/core";
import type { z } from "zod";
import { newId, now, rows } from "./db";
import { ApiException, notFound, readBody, reply, type AppEnv, type Principal } from "./http";
import { kbRef, queueStatement } from "./kb/queue";

interface MemoryRow {
  id: string; scope_key: string; kind: MemoryNote["kind"]; title: string; body: string; source: MemoryNote["source"]; evidence: string; pinned: number;
  status: MemoryNote["status"]; superseded_by: string | null; expires_at: string | null; author_id: string; author_kind: MemoryNote["authorKind"];
  rev: number; created_at: string; updated_at: string;
}
const toNote = (row: MemoryRow): MemoryNote => ({
  id: row.id, scope: row.scope_key, kind: row.kind, title: row.title, body: row.body, source: row.source, evidence: row.evidence, pinned: row.pinned === 1,
  status: row.status, supersededBy: row.superseded_by, expiresAt: row.expires_at, authorId: row.author_id, authorKind: row.author_kind, rev: row.rev,
  createdAt: row.created_at, updatedAt: row.updated_at,
});

const forbid = (reason?: string) => new ApiException("FORBIDDEN", reason ?? "Not allowed.");
const authorKind = (p: Principal): MemoryNote["authorKind"] => (p.actor === "agent" ? "agent" : p.kind === "token" ? "token" : "user");
const LIVE = "status = 'active' AND (expires_at IS NULL OR expires_at > ?2)";

export function assertNoSecret(...texts: (string | undefined)[]): void {
  for (const text of texts) {
    const found = text ? findSecret(text) : null;
    if (found) throw new ApiException("BAD_REQUEST", `That looks like ${/^[aeiouAEIOU]/.test(found) ? "an" : "a"} ${found}. Sektor never stores secrets in memory or the backlog.`);
  }
}

/** Notes this principal may read, newest first, optionally filtered by words. */
export async function listMemory(env: Env, principal: Principal, opts: { query?: string; limit?: number } = {}): Promise<MemoryNote[]> {
  const scopes = readableScopes(principal).filter((s) => !s.startsWith("cap:"));
  const like = opts.query ? `%${opts.query.replace(/[%_]/g, "")}%` : null;
  const result = await env.DB.prepare(`SELECT * FROM sektor_memory WHERE scope_key IN (SELECT value FROM json_each(?1)) AND ${LIVE}
      ${like ? "AND (title LIKE ?3 OR body LIKE ?3)" : ""} ORDER BY pinned DESC, updated_at DESC LIMIT ${Math.min(opts.limit ?? 200, 500)}`)
    .bind(...(like ? [JSON.stringify(scopes), now(), like] : [JSON.stringify(scopes), now()])).all<MemoryRow>();
  return rows<MemoryRow>(result).map(toNote);
}

/** Proposals a principal may see: curators see every shared one, everyone sees their own scope's. */
export async function listProposals(env: Env, principal: Principal): Promise<MemoryNote[]> {
  const curator = canDo(principal, "mem.approve").ok;
  // Curators see shared proposals only in scopes they can read; private (user:) proposals only reach their owner.
  const shared = curator ? readableScopes(principal).filter((s) => s === "org" || s.startsWith("role:")) : [];
  const result = await env.DB.prepare("SELECT * FROM sektor_memory WHERE status = 'proposed' AND (scope_key = ?1 OR scope_key IN (SELECT value FROM json_each(?2))) ORDER BY created_at DESC LIMIT 100")
    .bind(`user:${principal.id}`, JSON.stringify(shared)).all<MemoryRow>();
  return rows<MemoryRow>(result).map(toNote);
}

/** Pinned notes, then the newest titles, capped at 400 tokens: the always-loaded part of the agent prompt. */
export async function memoryIndex(env: Env, principal: Principal, budget = 400): Promise<MemoryIndex & { text: string }> {
  const notes = await listMemory(env, principal, { limit: 120 });
  const lines: string[] = [];
  const picked: MemoryIndex["notes"] = [];
  let tokens = 0;
  for (const note of notes) {
    const scope = note.scope.startsWith("user:") ? "you" : note.scope;
    const line = `- [m:${note.id}] (${scope}${note.pinned ? ", pinned" : ""}) ${note.title}${note.pinned ? `: ${note.body.slice(0, 160)}` : ""}`;
    const cost = estimateTokens(line);
    if (tokens + cost > budget) break;
    lines.push(line);
    picked.push({ id: note.id, scope: note.scope, kind: note.kind, title: note.title, pinned: note.pinned });
    tokens += cost;
  }
  const more = notes.length - picked.length;
  if (more > 0) lines.push(`(${more} more: use recall or memory.search)`);
  return { notes: picked, more, tokens, text: lines.join("\n") };
}

export interface WriteOptions { /** The agent may write user memory directly only when the user asked it to remember. */ userAsked?: boolean }

export async function writeMemory(env: Env, principal: Principal, raw: z.input<typeof memoryInputSchema>, opts: WriteOptions = {}): Promise<MemoryNote> {
  const input = memoryInputSchema.parse(raw);
  assertNoSecret(input.title, input.body, input.evidence);
  const scope = scopeKeyFor(principal, input.scope);
  const decision = canDo(principal, "mem.write", { scope, tainted: principal.tainted });
  if (!decision.ok) throw forbid(decision.reason);
  const agent = principal.actor === "agent";
  let status: MemoryNote["status"] = decision.proposeOnly || decision.needsApproval ? "proposed" : "active";
  if (agent && scope.startsWith("user:") && !opts.userAsked) status = "proposed";
  const source: MemoryNote["source"] = agent ? "inferred" : principal.kind === "token" ? "inferred" : (input.source ?? "stated");
  const id = newId("mem");
  const at = now();
  const statements: D1PreparedStatement[] = [
    env.DB.prepare(`INSERT INTO sektor_memory (id, scope_key, kind, title, body, source, evidence, pinned, status, expires_at, author_id, author_kind, rev, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, ?13, ?13)`)
      .bind(id, scope, input.kind, input.title, input.body, source, input.evidence ?? "", input.pinned && status === "active" ? 1 : 0, status, input.expiresAt ?? null,
        principal.kind === "token" && principal.ownerUserId ? principal.ownerUserId : principal.id, authorKind(principal), at),
  ];
  if (status === "active") statements.push(queueStatement(env, kbRef("memory", id)));
  await env.DB.batch(statements);
  const row = await env.DB.prepare("SELECT * FROM sektor_memory WHERE id = ?1").bind(id).first<MemoryRow>();
  return toNote(row!);
}

async function loadNote(env: Env, id: string): Promise<MemoryRow> {
  const row = await env.DB.prepare("SELECT * FROM sektor_memory WHERE id = ?1").bind(id).first<MemoryRow>();
  if (!row) throw notFound("The note");
  return row;
}

/** Proposals in a user's own scope can be approved by that user; shared proposals need a human curator. */
function canApprove(principal: Principal, row: MemoryRow): boolean {
  if (principal.actor === "agent" || principal.kind !== "user") return false;
  if (row.scope_key === `user:${principal.id}`) return true;
  if (row.scope_key.startsWith("user:")) return false;
  return canDo(principal, "mem.approve").ok && canReadScope(principal, row.scope_key);
}

export async function patchMemory(env: Env, principal: Principal, id: string, raw: z.infer<typeof memoryPatchSchema>): Promise<MemoryNote> {
  const row = await loadNote(env, id);
  if (!canReadScope(principal, row.scope_key) && !(row.status === "proposed" && canApprove(principal, row))) throw notFound("The note");
  const decision = canDo(principal, "mem.write", { scope: row.scope_key, tainted: principal.tainted });
  if (!decision.ok || decision.proposeOnly || decision.needsApproval) throw forbid(decision.reason ?? "Only a curator can change shared notes.");
  assertNoSecret(raw.title, raw.body);
  const result = await env.DB.batch([
    env.DB.prepare("UPDATE sektor_memory SET title = COALESCE(?3, title), body = COALESCE(?4, body), pinned = COALESCE(?5, pinned), expires_at = CASE WHEN ?6 = 1 THEN ?7 ELSE expires_at END, rev = rev + 1, updated_at = ?8 WHERE id = ?1 AND rev = ?2")
      .bind(id, raw._rev, raw.title ?? null, raw.body ?? null, raw.pinned === undefined ? null : raw.pinned ? 1 : 0, raw.expiresAt !== undefined ? 1 : 0, raw.expiresAt ?? null, now()),
    queueStatement(env, kbRef("memory", id)),
  ]);
  if (!result[0]?.meta.changes) throw new ApiException("REV_CONFLICT", "Someone changed this note. Reload it and try again.");
  return toNote(await loadNote(env, id));
}

export async function approveMemory(env: Env, principal: Principal, id: string): Promise<MemoryNote> {
  const row = await loadNote(env, id);
  if (row.status !== "proposed") throw new ApiException("CONFLICT", "This note is not waiting for approval.");
  if (!canApprove(principal, row)) throw forbid("Only a curator approves shared notes.");
  await env.DB.batch([
    env.DB.prepare("UPDATE sektor_memory SET status = 'active', rev = rev + 1, updated_at = ?2 WHERE id = ?1").bind(id, now()),
    queueStatement(env, kbRef("memory", id)),
  ]);
  return toNote(await loadNote(env, id));
}

/** Forgetting deletes the note, its chunks and FTS rows, and leaves a tombstone so a restore never brings it back. */
export async function forgetMemory(env: Env, principal: Principal, id: string): Promise<void> {
  const row = await loadNote(env, id);
  const visible = canReadScope(principal, row.scope_key) || (row.status === "proposed" && canApprove(principal, row));
  if (!visible) throw notFound("The note");
  // A person's own proposals, and a token's own proposals, can always be withdrawn.
  const ownerId = principal.kind === "token" ? principal.ownerUserId ?? principal.id : principal.id;
  const ownProposal = row.status === "proposed" && (row.scope_key === `user:${principal.id}` || row.author_id === ownerId);
  if (row.scope_key.startsWith("user:") && row.scope_key !== `user:${principal.id}` && !ownProposal) throw notFound("The note");
  const decision = ownProposal ? { ok: true } : canDo(principal, "mem.delete", { scope: row.scope_key, tainted: principal.tainted });
  if (!decision.ok || ("needsApproval" in decision && decision.needsApproval)) throw forbid(("reason" in decision ? decision.reason : undefined) ?? "Not allowed.");
  const chunkIds = rows<{ id: string }>(await env.DB.prepare("SELECT id FROM sektor_kb_chunks WHERE source = 'memory' AND source_id = ?1").bind(id).all()).map((r) => r.id);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sektor_memory WHERE id = ?1").bind(id),
    env.DB.prepare("INSERT OR REPLACE INTO sektor_memory_tombstones (id, forgotten_at) VALUES (?1, ?2)").bind(id, now()),
    env.DB.prepare("DELETE FROM sektor_kb_fts WHERE chunk_id IN (SELECT id FROM sektor_kb_chunks WHERE source = 'memory' AND source_id = ?1)").bind(id),
    env.DB.prepare("DELETE FROM sektor_kb_chunks WHERE source = 'memory' AND source_id = ?1").bind(id),
  ]);
  await deleteVectors(env, chunkIds);
}

/** Replaces a note with a newer one; the old one stays readable as history but drops out of the index. */
export async function supersedeMemory(env: Env, principal: Principal, id: string, raw: z.input<typeof memoryInputSchema>, opts: WriteOptions = {}): Promise<MemoryNote> {
  const old = await loadNote(env, id);
  if (!canReadScope(principal, old.scope_key)) throw notFound("The note");
  const fresh = await writeMemory(env, principal, { ...raw, scope: old.scope_key.startsWith("user:") ? "user" : (old.scope_key as "org") }, opts);
  if (fresh.status === "active") {
    await env.DB.batch([
      env.DB.prepare("UPDATE sektor_memory SET status = 'superseded', superseded_by = ?2, updated_at = ?3 WHERE id = ?1").bind(id, fresh.id, now()),
      queueStatement(env, kbRef("memory", id), "delete"),
    ]);
  }
  return fresh;
}

export function registerMemory(app: Hono<AppEnv>): void {
  app.get("/api/memory", async (c) => {
    const principal = c.get("principal");
    const [notes, proposals] = await Promise.all([listMemory(c.env, principal, { query: c.req.query("q") }), listProposals(c.env, principal)]);
    return reply(c, "GET /api/memory", { notes, proposals, canCurate: canDo(principal, "mem.approve").ok });
  });
  app.get("/api/memory/index", async (c) => {
    const { notes, more, tokens, text } = await memoryIndex(c.env, c.get("principal"));
    return reply(c, "GET /api/memory/index", { notes, more, tokens, text });
  });
  app.post("/api/memory", async (c) => {
    const principal = c.get("principal");
    const body = await readBody(c, memoryInputSchema, 8192);
    const note = await writeMemory(c.env, principal, body, { userAsked: true });
    c.set("audit", { action: note.status === "proposed" ? "memory.propose" : "memory.write", target: `memory:${note.id}`, keys: { scope: note.scope } });
    return reply(c, "POST /api/memory", note, 201);
  });
  app.patch("/api/memory/:id", async (c) => {
    const body = await readBody(c, memoryPatchSchema, 8192);
    const note = await patchMemory(c.env, c.get("principal"), c.req.param("id"), body);
    c.set("audit", { action: "memory.update", target: `memory:${note.id}` });
    return reply(c, "PATCH /api/memory/:id", note);
  });
  app.post("/api/memory/:id/approve", async (c) => {
    const note = await approveMemory(c.env, c.get("principal"), c.req.param("id"));
    c.set("audit", { action: "memory.approve", target: `memory:${note.id}` });
    return reply(c, "POST /api/memory/:id/approve", note);
  });
  app.delete("/api/memory/:id", async (c) => {
    await forgetMemory(c.env, c.get("principal"), c.req.param("id"));
    c.set("audit", { action: "memory.forget", target: `memory:${c.req.param("id")}` });
    return reply(c, "DELETE /api/memory/:id", { deleted: true });
  });
}
