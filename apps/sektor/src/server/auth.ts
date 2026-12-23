/** Users, sessions, API tokens and request authentication. */
import type { Hono, MiddlewareHandler } from "hono";
import {
  loginSchema, passwordResetSchema, setupSchema, sha256Hex, tokenCreateSchema, userCreateSchema,
  type ApiTokenInfo, type AuthUser, type Role, type TokenScope,
} from "@sektor/core";
import { ensureReady } from "./bootstrap";
import { newId, now, parse, readCookie } from "./db";
import { ApiException, defer, isSameOrigin, notFound, readBody, reply, type AppContext, type AppEnv, type Principal } from "./http";
import { base64Url, constantTimeEqual, randomBytes, toBase64 } from "./random";

const COOKIE = "sektor_session";
const SESSION_DAYS = 30;
const MAX_FAILURES = 8;
const LOCK_MS = 60_000;
const DAY_MS = 86_400_000;

interface UserRow {
  id: string; email: string; name: string; role: Role; pw_hash: string; pw_salt: string; pw_iters: number; created_at: string; last_login_at: string | null;
}
const toUser = (row: Omit<UserRow, "pw_hash" | "pw_salt" | "pw_iters">): AuthUser =>
  ({ id: row.id, email: row.email, name: row.name, role: row.role, createdAt: row.created_at, lastLoginAt: row.last_login_at });

/* ---------------------------- passwords ---------------------------- */

const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** Workers refuses more than 100,000 PBKDF2 iterations, so the setting is clamped. Default 25,000 fits Workers Free CPU. */
export function iterations(env: Env): number {
  const wanted = Number.parseInt(env.SEKTOR_PBKDF2_ITERS ?? "", 10);
  return Math.min(100_000, Math.max(10_000, Number.isFinite(wanted) ? wanted : 25_000));
}

async function deriveTimed(password: string, salt: Uint8Array<ArrayBuffer>, iters: number): Promise<{ bytes: Uint8Array; ms: number }> {
  const started = Date.now();
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: iters }, key, 256));
  return { bytes, ms: Math.max(0, Date.now() - started) };
}

const recordHashMsStatement = (env: Env, ms: number) =>
  env.DB.prepare("INSERT INTO sektor_meta (key, value) VALUES ('last_hash_ms', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(String(Math.round(ms)));

async function hashPassword(env: Env, password: string) {
  const salt = randomBytes(16);
  const iters = iterations(env);
  const { bytes, ms } = await deriveTimed(password, salt, iters);
  return { hash: toBase64(bytes), salt: toBase64(salt), iters, ms };
}

const DUMMY = { hash: toBase64(new Uint8Array(32)), salt: toBase64(new Uint8Array(16)) };

/* ---------------------------- sessions ---------------------------- */

async function startSession(c: AppContext, userId: string): Promise<void> {
  const token = base64Url(randomBytes(32));
  const expires = new Date(Date.now() + SESSION_DAYS * DAY_MS).toISOString();
  await c.env.DB.prepare("INSERT INTO sektor_sessions (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, ?3, ?4)")
    .bind(await sha256Hex(token), userId, now(), expires).run();
  setCookie(c, token, SESSION_DAYS * 86_400);
}

function setCookie(c: AppContext, value: string, maxAge: number): void {
  const secure = new URL(c.req.url).protocol === "https:" ? "; Secure" : "";
  c.header("Set-Cookie", `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}

export async function sessionUser(env: Env, request: Request): Promise<AuthUser | null> {
  const token = readCookie(request, COOKIE);
  if (!token || !/^[\w-]{40,64}$/.test(token)) return null;
  const row = await env.DB.prepare(
    "SELECT u.id, u.email, u.name, u.role, u.created_at, u.last_login_at FROM sektor_sessions s JOIN sektor_users u ON u.id = s.user_id WHERE s.token_hash = ?1 AND s.expires_at > ?2",
  ).bind(await sha256Hex(token), now()).first<UserRow>();
  return row ? toUser(row) : null;
}

function bearer(request: Request): string | null {
  return /^Bearer\s+(\S+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1] ?? null;
}

async function tokenPrincipal(c: AppContext, token: string): Promise<Principal | null> {
  if (!/^sk_live_[\w-]{43}$/.test(token)) return null;
  const row = await c.env.DB.prepare("SELECT id, name, scopes, last_used_at FROM sektor_api_tokens WHERE token_hash = ?1")
    .bind(await sha256Hex(token)).first<{ id: string; name: string; scopes: string; last_used_at: string | null }>();
  if (!row) return null;
  // At most one write an hour per token keeps busy agents from spending the daily D1 write allowance.
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 3_600_000) {
    defer(c, c.env.DB.prepare("UPDATE sektor_api_tokens SET last_used_at = ?1 WHERE id = ?2").bind(now(), row.id).run());
  }
  return { kind: "token", id: row.id, role: "editor", label: row.name, scopes: parse<TokenScope[]>(row.scopes) };
}

const isMutation = (method: string) => !["GET", "HEAD", "OPTIONS"].includes(method);

function requireSameOrigin(request: Request, strict: boolean): void {
  const same = isSameOrigin(request);
  const crossSite = request.headers.get("Sec-Fetch-Site") === "cross-site";
  if (same === false || crossSite || (strict && same === null)) {
    throw new ApiException("CSRF", "This request did not come from your own site.");
  }
}

/** Resolves the caller for a scope. A Bearer header always wins over a cookie. */
export async function authenticate(c: AppContext, scope: TokenScope): Promise<Principal> {
  const token = bearer(c.req.raw);
  if (token) {
    const principal = await tokenPrincipal(c, token);
    if (!principal) throw new ApiException("UNAUTHORIZED", "This token is not valid.");
    if (principal.kind === "token" && !principal.scopes.includes(scope)) throw new ApiException("FORBIDDEN", `This token needs the ${scope} scope.`);
    return principal;
  }
  const user = await sessionUser(c.env, c.req.raw);
  if (!user) throw new ApiException("UNAUTHORIZED", "Sign in to continue.");
  if (isMutation(c.req.method)) requireSameOrigin(c.req.raw, true);
  return { kind: "user", id: user.id, role: user.role, label: user.name, user };
}

/** Addresses outside this list are 404 for everyone, signed in or not. */
const KNOWN_API = /^\/api\/(?:auth|tokens|dashboard|modules|pages|schemas|media|blog|settings|agents|public|sectors|versions|health)(?:\/|$)/;

/** Endpoints restricted exclusively to signed-in owner sessions (never tokens, editors, or viewers). */
const SESSION_OWNER_ONLY = /^\/api\/(?:tokens|settings\/users)(?:\/|$)/;

/** Endpoints restricted to owners (or admin:write CLI tokens); editors and viewers receive 403 FORBIDDEN. */
const ROLE_OWNER_ONLY = /^\/api\/versions\/(?:config|backups|upgrade|revert)(?:\/|$)/;

/** Guards every /api route registered after it. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!KNOWN_API.test(c.req.path)) throw new ApiException("NOT_FOUND", "There is no such endpoint.");
  const principal = await authenticate(c, "admin:write");
  const { path, method } = c.req;
  if (SESSION_OWNER_ONLY.test(path) && (principal.kind === "token" || principal.role !== "owner")) {
    throw new ApiException("FORBIDDEN", "Only a signed-in owner can manage users and tokens.");
  }
  const isSectorPurge = method === "DELETE" && /^\/api\/sectors\/install\/[^/]+$/.test(path)
    && (c.req.query("purge") === "1" || c.req.query("purge") === "true");
  if ((ROLE_OWNER_ONLY.test(path) || isSectorPurge) && principal.kind === "user" && principal.role !== "owner") {
    throw new ApiException("FORBIDDEN", "Only an owner can perform this operation.");
  }
  if (isMutation(method) && principal.role === "viewer") throw new ApiException("FORBIDDEN", "Viewers can look but not change anything.");
  c.set("principal", principal);
  await next();
};

/* ---------------------------- routes ---------------------------- */

const USER_COLUMNS = "id, email, name, role, created_at, last_login_at";

/** Routes that answer before sign-in. */
export function registerPublicAuth(app: Hono<AppEnv>): void {
  app.get("/api/auth/status", async (c) => {
    const [user, existing] = await Promise.all([sessionUser(c.env, c.req.raw), c.env.DB.prepare("SELECT 1 AS found FROM sektor_users LIMIT 1").first()]);
    return reply(c, "GET /api/auth/status", { needsSetup: !existing, authenticated: user !== null });
  });

  app.post("/api/auth/setup", async (c) => {
    requireSameOrigin(c.req.raw, false);
    const done = new ApiException("SETUP_DONE", "This site already has an owner. Sign in instead.");
    if (await c.env.DB.prepare("SELECT 1 AS found FROM sektor_users LIMIT 1").first()) throw done;
    const body = await readBody(c, setupSchema, 8192);
    const { hash, salt, iters, ms } = await hashPassword(c.env, body.password);
    const user: AuthUser = { id: newId("usr"), email: body.email.toLowerCase(), name: body.name, role: "owner", createdAt: now(), lastLoginAt: now() };
    // The emptiness check runs inside the insert, so two simultaneous setups cannot both win.
    const [result] = await c.env.DB.batch([
      c.env.DB.prepare(
        "INSERT INTO sektor_users (id, email, name, role, pw_hash, pw_salt, pw_iters, created_at, last_login_at) SELECT ?1, ?2, ?3, 'owner', ?4, ?5, ?6, ?7, ?7 WHERE NOT EXISTS (SELECT 1 FROM sektor_users)",
      ).bind(user.id, user.email, user.name, hash, salt, iters, user.createdAt),
      recordHashMsStatement(c.env, ms),
    ]);
    if (result?.meta.changes !== 1) throw done;
    await startSession(c, user.id);
    return reply(c, "POST /api/auth/setup", user, 201);
  });

  app.post("/api/auth/login", async (c) => {
    requireSameOrigin(c.req.raw, false);
    const body = await readBody(c, loginSchema, 8192);
    const at = now();
    // Counting the attempt before checking the password stops parallel guesses from slipping past the limit.
    const row = await c.env.DB.prepare(
      `UPDATE sektor_users SET
         locked_until = CASE WHEN failed_logins + 1 >= ?3 THEN ?4 ELSE NULL END,
         failed_logins = CASE WHEN failed_logins + 1 >= ?3 THEN 0 ELSE failed_logins + 1 END
       WHERE email = ?1 AND (locked_until IS NULL OR locked_until <= ?2) RETURNING *`,
    ).bind(body.email, at, MAX_FAILURES, new Date(Date.now() + LOCK_MS).toISOString()).first<UserRow>();
    const known = row ?? (await c.env.DB.prepare("SELECT 1 AS found FROM sektor_users WHERE email = ?1").bind(body.email).first());
    if (known && !row) throw new ApiException("RATE_LIMITED", "Too many attempts. Wait a minute, then try again.");
    const configuredIters = iterations(c.env);
    const stored = row ? { hash: row.pw_hash, salt: row.pw_salt, iters: row.pw_iters } : { ...DUMMY, iters: configuredIters };
    const derived = await deriveTimed(body.password, fromBase64(stored.salt), stored.iters);
    const matches = constantTimeEqual(derived.bytes, fromBase64(stored.hash));
    if (!row || !matches) throw new ApiException("UNAUTHORIZED", "That email and password do not match.");
    let lastHashMs = derived.ms;
    if (row.pw_iters > configuredIters) {
      // Transparently down-rehash legacy high-iteration passwords to fit Workers Free CPU headroom.
      const rehashed = await hashPassword(c.env, body.password);
      lastHashMs = rehashed.ms;
      await c.env.DB.batch([
        c.env.DB.prepare(
          "UPDATE sektor_users SET pw_hash = ?1, pw_salt = ?2, pw_iters = ?3, failed_logins = 0, locked_until = NULL, last_login_at = ?4 WHERE id = ?5",
        ).bind(rehashed.hash, rehashed.salt, rehashed.iters, at, row.id),
        recordHashMsStatement(c.env, lastHashMs),
      ]);
    } else {
      await c.env.DB.batch([
        c.env.DB.prepare("UPDATE sektor_users SET failed_logins = 0, locked_until = NULL, last_login_at = ?1 WHERE id = ?2").bind(at, row.id),
        recordHashMsStatement(c.env, lastHashMs),
      ]);
    }
    await startSession(c, row.id);
    return reply(c, "POST /api/auth/login", { ...toUser(row), lastLoginAt: at });
  });
}

/** Routes behind requireAuth: session info, tokens and users. */
export function registerAuth(app: Hono<AppEnv>): void {
  app.get("/api/auth/me", (c) => {
    const principal = c.get("principal");
    if (principal.kind !== "user") throw new ApiException("FORBIDDEN", "Tokens have no user profile.");
    return reply(c, "GET /api/auth/me", principal.user);
  });

  app.get("/api/tokens", async (c) => {
    const { results } = await c.env.DB.prepare("SELECT id, name, prefix, scopes, created_at, last_used_at FROM sektor_api_tokens ORDER BY created_at DESC")
      .all<{ id: string; name: string; prefix: string; scopes: string; created_at: string; last_used_at: string | null }>();
    return reply(c, "GET /api/tokens", results.map((row): ApiTokenInfo => (
      { id: row.id, name: row.name, prefix: row.prefix, scopes: parse(row.scopes), createdAt: row.created_at, lastUsedAt: row.last_used_at })));
  });

  app.post("/api/tokens", async (c) => {
    const body = await readBody(c, tokenCreateSchema, 8192);
    const token = `sk_live_${base64Url(randomBytes(32))}`;
    const info: ApiTokenInfo = { id: newId("tok"), name: body.name, prefix: token.slice(0, 12), scopes: [...new Set(body.scopes)], createdAt: now(), lastUsedAt: null };
    await c.env.DB.prepare("INSERT INTO sektor_api_tokens (id, name, prefix, token_hash, scopes, created_by, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .bind(info.id, info.name, info.prefix, await sha256Hex(token), JSON.stringify(info.scopes), c.get("principal").id, info.createdAt).run();
    c.set("audit", { action: "token.create", target: `token:${info.id}`, keys: body });
    return reply(c, "POST /api/tokens", { ...info, token }, 201);
  });

  app.delete("/api/tokens/:id", async (c) => {
    const id = c.req.param("id");
    const result = await c.env.DB.prepare("DELETE FROM sektor_api_tokens WHERE id = ?1").bind(id).run();
    if (!result.meta.changes) throw notFound("The token");
    c.set("audit", { action: "token.revoke", target: `token:${id}` });
    return reply(c, "DELETE /api/tokens/:id", { deleted: true });
  });

  app.get("/api/settings/users", async (c) => {
    const { results } = await c.env.DB.prepare(`SELECT ${USER_COLUMNS} FROM sektor_users ORDER BY created_at`).all<UserRow>();
    return reply(c, "GET /api/settings/users", results.map(toUser));
  });

  app.post("/api/settings/users", async (c) => {
    const body = await readBody(c, userCreateSchema, 8192);
    const { hash, salt, iters } = await hashPassword(c.env, body.password);
    const user: AuthUser = { id: newId("usr"), email: body.email.toLowerCase(), name: body.name, role: body.role, createdAt: now(), lastLoginAt: null };
    const result = await c.env.DB.prepare(
      "INSERT INTO sektor_users (id, email, name, role, pw_hash, pw_salt, pw_iters, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8) ON CONFLICT (email) DO NOTHING",
    ).bind(user.id, user.email, user.name, user.role, hash, salt, iters, user.createdAt).run();
    if (!result.meta.changes) throw new ApiException("CONFLICT", "Someone already uses that email.");
    c.set("audit", { action: "user.create", target: `user:${user.id}`, keys: body });
    return reply(c, "POST /api/settings/users", user, 201);
  });

  app.post("/api/settings/users/:id/password", async (c) => {
    const id = c.req.param("id");
    const body = await readBody(c, passwordResetSchema, 8192);
    const { hash, salt, iters } = await hashPassword(c.env, body.password);
    const [updated] = await c.env.DB.batch([
      c.env.DB.prepare("UPDATE sektor_users SET pw_hash = ?1, pw_salt = ?2, pw_iters = ?3, failed_logins = 0, locked_until = NULL WHERE id = ?4").bind(hash, salt, iters, id),
      c.env.DB.prepare("DELETE FROM sektor_sessions WHERE user_id = ?1").bind(id),
    ]);
    if (!updated?.meta.changes) throw notFound("The user");
    c.set("audit", { action: "user.password", target: `user:${id}` });
    return reply(c, "POST /api/settings/users/:id/password", { reset: true });
  });

  app.delete("/api/settings/users/:id", async (c) => {
    const id = c.req.param("id");
    if (!(await c.env.DB.prepare("SELECT 1 AS found FROM sektor_users WHERE id = ?1").bind(id).first())) throw notFound("The user");
    const gone = "AND NOT EXISTS (SELECT 1 FROM sektor_users WHERE id = ?1)";
    const [removed] = await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM sektor_users WHERE id = ?1 AND (role <> 'owner' OR (SELECT COUNT(*) FROM sektor_users WHERE role = 'owner') > 1)").bind(id),
      c.env.DB.prepare(`DELETE FROM sektor_sessions WHERE user_id = ?1 ${gone}`).bind(id),
      c.env.DB.prepare(`DELETE FROM sektor_api_tokens WHERE created_by = ?1 ${gone}`).bind(id),
    ]);
    if (!removed?.meta.changes) throw new ApiException("CONFLICT", "The last owner cannot be deleted.");
    c.set("audit", { action: "user.delete", target: `user:${id}` });
    return reply(c, "DELETE /api/settings/users/:id", { deleted: true });
  });
}

/** Signing out works for every role and even when the session has already expired. */
export function registerLogout(app: Hono<AppEnv>): void {
  app.post("/api/auth/logout", async (c) => {
    requireSameOrigin(c.req.raw, true);
    const token = readCookie(c.req.raw, COOKIE);
    if (token) await c.env.DB.prepare("DELETE FROM sektor_sessions WHERE token_hash = ?1").bind(await sha256Hex(token)).run();
    setCookie(c, "", 0);
    return reply(c, "POST /api/auth/logout", { signedOut: true });
  });
}

export const bootstrapped: MiddlewareHandler<AppEnv> = async (c, next) => {
  await ensureReady(c.env);
  await next();
};
