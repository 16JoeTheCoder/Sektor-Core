/** Operator sessions, slash playbooks and compound turn checkpoints (atomic multi-table rewind). */
import type { Hono } from "hono";
import {
  checkpointBeginSchema, operatorSessionInputSchema, playbookInputSchema,
  type OperatorMode, type OperatorSession, type OperatorSessionSummary, type OperatorTurnCheckpoint, type SlashPlaybook,
} from "@sektor/core";
import { z } from "zod";
import { bumpVersion, clearContextCache, newId, now, parse, rows } from "../db";
import { ApiException, notFound, readBody, reply, type AppEnv, type Principal } from "../http";
import { invalidateBriefCache } from "../sectors";
import {
  CHECKPOINT_TABLES, asScopedSnapshot, readScopes, restoreScopedStatements, restoreStatements, scopeKey,
  type ContentTable, type ScopeTarget, type ScopedSnapshot,
} from "../tables";

interface SessionRow { id: string; title: string; profile_id: string | null; mode: OperatorMode; locale: string; branch: string | null; messages: string; created_by: string; created_at: string; updated_at: string }
const toSession = (row: SessionRow): OperatorSession => ({
  id: row.id, title: row.title, profileId: row.profile_id, mode: row.mode, locale: row.locale, branch: row.branch, messages: parse(row.messages), createdAt: row.created_at, updatedAt: row.updated_at,
});
interface PlaybookRow { id: string; command: string; title: string; description: string; prompt: string; mode: OperatorMode; built_in: number; created_at: string }
const toPlaybook = (row: PlaybookRow): SlashPlaybook => ({ id: row.id, command: row.command, title: row.title, description: row.description, prompt: row.prompt, mode: row.mode, builtIn: row.built_in === 1, createdAt: row.created_at });
interface CheckpointRow { turn_id: string; session_id: string; status: OperatorTurnCheckpoint["status"]; scopes: string; snapshot: string; touched: string; created_at: string; updated_at: string }
const toCheckpoint = (row: CheckpointRow): OperatorTurnCheckpoint => ({ turnId: row.turn_id, sessionId: row.session_id, status: row.status, snapshot: {}, touched: parse(row.touched), createdAt: row.created_at, updatedAt: row.updated_at });

const MAX_SNAPSHOT_BYTES = 900_000;

/**
 * v2.4.0: a chat is private to its author. Owners may read anyone's (read-only, for the Flight Recorder) only when
 * they ask for it with ?audit=1; nobody else ever sees another person's chats, summaries or the context they held.
 */
async function loadOwnSession(env: Env, id: string, principal: Principal, audit = false): Promise<SessionRow> {
  const row = await env.DB.prepare("SELECT * FROM sektor_operator_sessions WHERE id = ?1").bind(id).first<SessionRow>();
  if (!row) throw notFound("The session");
  const mine = row.created_by === principal.id;
  if (!mine && !(audit && principal.kind === "user" && principal.role === "owner")) throw notFound("The session");
  return row;
}

async function assertTurnOwner(env: Env, sessionId: string, principal: Principal): Promise<void> {
  const row = await env.DB.prepare("SELECT created_by FROM sektor_operator_sessions WHERE id = ?1").bind(sessionId).first<{ created_by: string }>();
  if (row && row.created_by !== principal.id && principal.role !== "owner") throw notFound("The session");
}

export function registerSessions(app: Hono<AppEnv>): void {
  const noViewer = (role: string) => {
    if (role === "viewer") throw new ApiException("FORBIDDEN", "Viewers cannot use the Operator.");
  };

  app.get("/api/operator/sessions", async (c) => {
    const principal = c.get("principal");
    const result = await c.env.DB.prepare("SELECT id, title, profile_id, mode, locale, branch, json_array_length(messages) AS n, created_at, updated_at FROM sektor_operator_sessions WHERE created_by = ?1 ORDER BY updated_at DESC LIMIT 100")
      .bind(principal.id).all<Omit<SessionRow, "messages" | "created_by"> & { n: number }>();
    const list: OperatorSessionSummary[] = rows<Omit<SessionRow, "messages" | "created_by"> & { n: number }>(result).map((row) => ({
      id: row.id, title: row.title, profileId: row.profile_id, mode: row.mode, locale: row.locale, branch: row.branch, messageCount: row.n, createdAt: row.created_at, updatedAt: row.updated_at,
    }));
    return reply(c, "GET /api/operator/sessions", list);
  });

  app.post("/api/operator/sessions", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, operatorSessionInputSchema, 1024 * 1024);
    const id = newId("ops");
    const at = now();
    await c.env.DB.prepare(`INSERT INTO sektor_operator_sessions (id, title, profile_id, mode, locale, branch, messages, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)`)
      .bind(id, body.title ?? "New session", body.profileId ?? null, body.mode ?? "manual", body.locale ?? "en", body.branch ?? null, JSON.stringify(body.messages ?? []), c.get("principal").id, at).run();
    const row = await c.env.DB.prepare("SELECT * FROM sektor_operator_sessions WHERE id = ?1").bind(id).first<SessionRow>();
    return reply(c, "POST /api/operator/sessions", toSession(row!), 201);
  });

  app.get("/api/operator/sessions/:id", async (c) => {
    const row = await loadOwnSession(c.env, c.req.param("id"), c.get("principal"), c.req.query("audit") === "1");
    return reply(c, "GET /api/operator/sessions/:id", toSession(row));
  });

  app.put("/api/operator/sessions/:id", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, operatorSessionInputSchema, 1024 * 1024);
    const row = await loadOwnSession(c.env, c.req.param("id"), c.get("principal"));
    await c.env.DB.prepare("UPDATE sektor_operator_sessions SET title = ?2, profile_id = ?3, mode = ?4, locale = ?5, branch = ?6, messages = ?7, updated_at = ?8 WHERE id = ?1")
      .bind(row.id, body.title ?? row.title, body.profileId === undefined ? row.profile_id : body.profileId, body.mode ?? row.mode, body.locale ?? row.locale,
        body.branch === undefined ? row.branch : body.branch, body.messages ? JSON.stringify(body.messages) : row.messages, now()).run();
    const fresh = await c.env.DB.prepare("SELECT * FROM sektor_operator_sessions WHERE id = ?1").bind(row.id).first<SessionRow>();
    return reply(c, "PUT /api/operator/sessions/:id", toSession(fresh!));
  });

  app.delete("/api/operator/sessions/:id", async (c) => {
    noViewer(c.get("principal").role);
    await loadOwnSession(c.env, c.req.param("id"), c.get("principal"));
    const result = await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM sektor_operator_checkpoints WHERE session_id = ?1").bind(c.req.param("id")),
      c.env.DB.prepare("DELETE FROM sektor_operator_sessions WHERE id = ?1").bind(c.req.param("id")),
    ]);
    if (!result[1]?.meta.changes) throw notFound("The session");
    return reply(c, "DELETE /api/operator/sessions/:id", { deleted: true });
  });

  /* ---------------- slash playbooks ---------------- */

  app.get("/api/operator/playbooks", async (c) => {
    // Read-only: the built-in playbooks are seeded by bootstrap (schema boot or a deploy that changes them).
    const result = await c.env.DB.prepare("SELECT * FROM sektor_playbooks ORDER BY built_in DESC, command").all<PlaybookRow>();
    return reply(c, "GET /api/operator/playbooks", rows<PlaybookRow>(result).map(toPlaybook));
  });

  app.post("/api/operator/playbooks", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, playbookInputSchema, 16_384);
    const id = newId("pb");
    try {
      await c.env.DB.prepare("INSERT INTO sektor_playbooks (id, command, title, description, prompt, mode, built_in, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)")
        .bind(id, body.command, body.title, body.description, body.prompt, body.mode, now()).run();
    } catch (error) {
      if (error instanceof Error && /UNIQUE/i.test(error.message)) throw new ApiException("CONFLICT", `/${body.command} already exists.`);
      throw error;
    }
    const row = await c.env.DB.prepare("SELECT * FROM sektor_playbooks WHERE id = ?1").bind(id).first<PlaybookRow>();
    return reply(c, "POST /api/operator/playbooks", toPlaybook(row!), 201);
  });

  app.delete("/api/operator/playbooks/:id", async (c) => {
    noViewer(c.get("principal").role);
    const result = await c.env.DB.prepare("DELETE FROM sektor_playbooks WHERE id = ?1 AND built_in = 0").bind(c.req.param("id")).run();
    if (!result.meta.changes) throw notFound("A custom playbook with that id");
    return reply(c, "DELETE /api/operator/playbooks/:id", { deleted: true });
  });

  /* ---------------- compound turn checkpoints ---------------- */

  app.post("/api/operator/checkpoints/begin", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, checkpointBeginSchema, 4096);
    await assertTurnOwner(c.env, body.sessionId, c.get("principal"));
    const turnId = newId("turn");
    const at = now();
    // Lazy copy-on-write: nothing is read here. The first mutating tool call of the turn captures only the rows it
    // is about to touch (ensureScopeSnapshotted), so Plan and read-only turns cost one small insert.
    await c.env.DB.batch([
      c.env.DB.prepare("INSERT INTO sektor_operator_checkpoints (turn_id, session_id, status, scopes, snapshot, touched, created_at, updated_at) VALUES (?1, ?2, 'open', '[]', '{}', '[]', ?3, ?3)")
        .bind(turnId, body.sessionId, at),
      // Keep the last 30 checkpoints per session (served by idx_sektor_checkpoints_session).
      c.env.DB.prepare(`DELETE FROM sektor_operator_checkpoints WHERE session_id = ?1 AND turn_id NOT IN (SELECT turn_id FROM sektor_operator_checkpoints WHERE session_id = ?1 ORDER BY created_at DESC LIMIT 30)`).bind(body.sessionId),
    ]);
    return reply(c, "POST /api/operator/checkpoints/begin", { turnId, scopes: body.scopes }, 201);
  });

  /** What a turn captured: scopes and snapshot size (the Flight Recorder and the tests read this; no row data). */
  app.get("/api/operator/checkpoints/:turnId", async (c) => {
    const row = await c.env.DB.prepare("SELECT turn_id, session_id, status, scopes, length(snapshot) AS bytes, created_at FROM sektor_operator_checkpoints WHERE turn_id = ?1")
      .bind(c.req.param("turnId")).first<{ turn_id: string; session_id: string; status: OperatorTurnCheckpoint["status"]; scopes: string; bytes: number; created_at: string }>();
    if (!row) throw notFound("The checkpoint");
    return reply(c, "GET /api/operator/checkpoints/:turnId", { turnId: row.turn_id, sessionId: row.session_id, status: row.status, scopes: parse<string[]>(row.scopes), snapshotBytes: row.bytes, createdAt: row.created_at });
  });

  app.post("/api/operator/checkpoints/:turnId/commit", async (c) => {
    noViewer(c.get("principal").role);
    const body = await readBody(c, z.strictObject({ touched: z.array(z.string().max(200)).max(200).optional() }), 32_768);
    const row = await c.env.DB.prepare("SELECT * FROM sektor_operator_checkpoints WHERE turn_id = ?1").bind(c.req.param("turnId")).first<CheckpointRow>();
    if (!row) throw notFound("The checkpoint");
    if (row.status !== "open") throw new ApiException("CONFLICT", `This checkpoint is already ${row.status}.`);
    await c.env.DB.prepare("UPDATE sektor_operator_checkpoints SET status = 'committed', touched = ?2, updated_at = ?3 WHERE turn_id = ?1").bind(row.turn_id, JSON.stringify(body.touched ?? []), now()).run();
    return reply(c, "POST /api/operator/checkpoints/:turnId/commit", toCheckpoint({ ...row, status: "committed", touched: JSON.stringify(body.touched ?? []) }));
  });

  app.post("/api/operator/checkpoints/:turnId/rewind", async (c) => {
    noViewer(c.get("principal").role);
    const row = await c.env.DB.prepare("SELECT * FROM sektor_operator_checkpoints WHERE turn_id = ?1").bind(c.req.param("turnId")).first<CheckpointRow>();
    if (!row) throw notFound("The checkpoint");
    await assertTurnOwner(c.env, row.session_id, c.get("principal"));
    if (row.status === "rewound") throw new ApiException("CONFLICT", "This turn was already rewound.");
    const raw = parse<unknown>(row.snapshot);
    const scoped = asScopedSnapshot(raw);
    let statements: ReturnType<typeof restoreStatements>["statements"];
    let restoredTables: Record<string, number>;
    let touchesPages: boolean;
    if (scoped) {
      ({ statements, restoredTables } = restoreScopedStatements(c.env, scoped));
      touchesPages = scoped.entries.some((entry) => entry.table === "sektor_pages");
    } else {
      // Pre-2.3 checkpoints hold whole tables.
      const snapshot = raw as Record<string, Record<string, unknown>[]>;
      const order = Object.values(CHECKPOINT_TABLES).flat().filter((table, index, all) => all.indexOf(table) === index && Object.hasOwn(snapshot, table)) as ContentTable[];
      ({ statements, restoredTables } = restoreStatements(c.env, snapshot, order));
      touchesPages = order.includes("sektor_pages");
    }
    // Revisions newer than the restored page revision would collide with the next save.
    if (touchesPages) statements.push(c.env.DB.prepare("DELETE FROM sektor_page_revisions WHERE rev > COALESCE((SELECT p.rev FROM sektor_pages p WHERE p.slug = sektor_page_revisions.slug), 0)"));
    statements.push(c.env.DB.prepare("UPDATE sektor_operator_checkpoints SET status = 'rewound', updated_at = ?2 WHERE turn_id = ?1").bind(row.turn_id, now()));
    statements.push(bumpVersion(c.env));
    // One atomic batch: users and sessions are never in the snapshot, so the owner stays signed in.
    await c.env.DB.batch(statements);
    clearContextCache();
    // Redirect rules are cached in KV; a rewind that restored them must not leave the old cache serving.
    if (Object.hasOwn(restoredTables, "sektor_redirects")) await c.env.KV.delete("sektor:redirects:v1").catch(() => {});
    await invalidateBriefCache(c.env);
    c.set("audit", { action: "operator.rewind", target: `turn:${row.turn_id}`, keys: { tables: Object.keys(restoredTables) } });
    return reply(c, "POST /api/operator/checkpoints/:turnId/rewind", { rewound: true, restored: restoredTables });
  });
}

/**
 * Copy-on-write capture for one open turn: reads only the target rows not captured yet and appends them to the
 * checkpoint. Called by the tool runner right before a mutating call. No open checkpoint means nothing to protect.
 */
export async function ensureScopeSnapshotted(env: Env, turnId: string, targets: ScopeTarget[]): Promise<number> {
  if (targets.length === 0) return 0;
  const row = await env.DB.prepare("SELECT status, scopes, snapshot, created_at FROM sektor_operator_checkpoints WHERE turn_id = ?1")
    .bind(turnId).first<{ status: string; scopes: string; snapshot: string; created_at: string }>();
  if (!row || row.status !== "open") return 0;
  const have = new Set(parse<string[]>(row.scopes));
  const missing = targets.filter((target) => !have.has(scopeKey(target)));
  if (missing.length === 0) return 0;
  const snapshot: ScopedSnapshot = asScopedSnapshot(parse<unknown>(row.snapshot)) ?? { mode: "scoped", since: row.created_at, entries: [] };
  snapshot.entries.push(...(await readScopes(env, missing)));
  for (const target of missing) have.add(scopeKey(target));
  const json = JSON.stringify(snapshot);
  if (json.length > MAX_SNAPSHOT_BYTES) throw new ApiException("TOO_LARGE", "This change touches too much data to checkpoint in one turn; split it into smaller turns.");
  await env.DB.prepare("UPDATE sektor_operator_checkpoints SET snapshot = ?2, scopes = ?3, updated_at = ?4 WHERE turn_id = ?1 AND status = 'open'")
    .bind(turnId, json, JSON.stringify([...have]), now()).run();
  return missing.length;
}
