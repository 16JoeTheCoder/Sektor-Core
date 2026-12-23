/** Key-only activity log: who, what and which fields. Values, emails and IP addresses are never written. */
import type { MiddlewareHandler } from "hono";
import { newId, now } from "./db";
import { defer, keyPaths, type AppEnv, type AuditNote, type Principal } from "./http";

export async function writeAudit(env: Env, principal: Principal, note: AuditNote, status: number): Promise<void> {
  await env.DB.prepare("INSERT INTO sektor_audit_log (id, at, actor_id, actor_kind, action, target, arg_keys, status) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
    .bind(newId("log"), now(), principal.id, principal.kind, note.action, note.target, JSON.stringify(note.keys === undefined ? [] : keyPaths(note.keys)), status).run();
}

/** Records mutations that handlers described with `c.set("audit", …)`, after the response is ready. */
export const audited: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const note = c.get("audit");
  if (note) defer(c, writeAudit(c.env, c.get("principal"), note, c.res.status));
};
