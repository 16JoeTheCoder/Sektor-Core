/** Envelope, errors, capped body reading and shared request types. */
import type { Context } from "hono";
import type { z } from "zod";
import {
  assertSafeValue, isPlainObject, PatchError, zodIssues,
  type ApiError, type ApiFail, type AuthUser, type ErrorCode, type Role, type RouteKey, type RouteRes, type TokenScope, type UserCap,
} from "@sektor/core";

/**
 * Who is acting. Site tokens act as editors; personal tokens (v2.4.0) act as the user who made them, limited to their
 * scopes. `actor: "agent"` marks in-process Operator calls so the policy never lets an agent inherit human-only powers.
 */
export type Principal =
  | { kind: "user"; id: string; role: Role; label: string; user: AuthUser; caps: UserCap[]; actor?: "human" | "agent"; tainted?: boolean }
  | { kind: "token"; id: string; role: Role; label: string; scopes: TokenScope[]; caps: UserCap[]; ownerUserId: string | null; actor?: "human" | "agent"; tainted?: boolean };

export interface AuditNote { action: string; target: string; keys?: unknown }
export type AppEnv = { Bindings: Env; Variables: { principal: Principal; audit: AuditNote | undefined } };
export type AppContext = Context<AppEnv>;

const STATUS = {
  BAD_REQUEST: 400, VALIDATION: 422, UNAUTHORIZED: 401, FORBIDDEN: 403, CSRF: 403, NOT_FOUND: 404, CONFLICT: 409, REV_CONFLICT: 409,
  POLICY_BLOCKED: 422, CONTRAST_BLOCKED: 422, MERGE_CONFLICT: 409, TOO_LARGE: 413, UNSUPPORTED_MEDIA: 415, RATE_LIMITED: 429, SETUP_DONE: 409, INTERNAL: 500,
} as const satisfies Record<ErrorCode, number>;

export class ApiException extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "ApiException";
    this.code = code;
    this.details = details;
  }
  get status() {
    return STATUS[this.code];
  }
  toJSON(): ApiError {
    return { code: this.code, message: this.message, ...(this.details === undefined ? {} : { details: this.details }) };
  }
}

export const notFound = (what: string) => new ApiException("NOT_FOUND", `${what} was not found.`);

const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/** Typed success reply: `data` must match the route's entry in ApiRoutes. */
export function reply<K extends RouteKey>(c: AppContext, _route: K, data: RouteRes<K>, status: 200 | 201 | 202 = 200): Response {
  return c.json({ ok: true, data }, status, HEADERS);
}

/** Turns any thrown value into a safe error. Unknown errors are logged, never described to the caller. */
export function toApiException(error: unknown): ApiException {
  if (error instanceof ApiException) return error;
  if (error instanceof PatchError) {
    return new ApiException(error.code === "LIMIT" ? "TOO_LARGE" : error.code === "TEST_FAILED" ? "CONFLICT" : "VALIDATION", error.message, [{ path: error.path, message: error.message }]);
  }
  if (isGuardError(error)) return new ApiException("REV_CONFLICT", "Someone else saved this first. Reload it and try again.");
  console.error(error);
  return new ApiException("INTERNAL", "Something went wrong on the server.");
}

export function errorResponse(c: AppContext, error: ApiException): Response {
  const body: ApiFail = { ok: false, error: error.toJSON() };
  return c.json(body, error.status, HEADERS);
}

/** Raised on purpose by guard statements to roll back a batch whose revision moved on. */
export function isGuardError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("NOT NULL constraint failed: sektor_meta.value");
}

/**
 * Reads a body up to `maxBytes`. A moderately oversized body is drained first, because closing the connection
 * while the client is still sending shows up there as a network error instead of a 413.
 */
export async function readBytes(request: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!request.body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size <= maxBytes) chunks.push(value);
    else {
      chunks.length = 0;
      if (size > maxBytes * 4) {
        await reader.cancel();
        break;
      }
    }
  }
  if (size > maxBytes) throw new ApiException("TOO_LARGE", `The request is larger than ${Math.floor(maxBytes / 1024)} KB.`);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export const JSON_LIMIT = 1024 * 1024;

export async function readJson(request: Request, maxBytes = JSON_LIMIT): Promise<unknown> {
  const bytes = await readBytes(request, maxBytes);
  if (bytes.byteLength === 0) return {};
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    assertSafeValue(value);
    return value;
  } catch {
    throw new ApiException("BAD_REQUEST", "The request body is not valid JSON.");
  }
}

export function validate<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issues = zodIssues(parsed.error);
    const first = issues[0];
    throw new ApiException("VALIDATION", first ? `${first.path ? `${first.path}: ` : ""}${first.message}` : "The request is not valid.", issues);
  }
  return parsed.data;
}

/** Reads and validates a JSON body; its key paths are kept for the audit log. */
export async function readBody<S extends z.ZodType>(c: AppContext, schema: S, maxBytes?: number): Promise<z.output<S>> {
  return validate(schema, await readJson(c.req.raw, maxBytes));
}

/** Runs work after the response when the platform allows it. Failures are logged and never reach the caller. */
export function defer(c: AppContext, work: Promise<unknown>): void {
  const safe = work.catch((error: unknown) => console.error(error));
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // No execution context outside a Worker request; the promise still runs.
  }
}

/** Key paths of an argument object, e.g. `ops[].path`. Values never leave this function. */
export function keyPaths(value: unknown, limit = 40): string[] {
  const out = new Set<string>();
  const walk = (node: unknown, path: string, depth: number): void => {
    if (out.size >= limit) return;
    if (Array.isArray(node) && depth < 3) {
      if (node.length === 0 || !isPlainObject(node[0])) out.add(`${path}[]`);
      else for (const item of node) walk(item, `${path}[]`, depth + 1);
    } else if (isPlainObject(node) && depth < 3) {
      for (const [key, item] of Object.entries(node)) walk(item, path ? `${path}.${key.slice(0, 64)}` : key.slice(0, 64), depth + 1);
    } else if (path) out.add(path);
  };
  walk(value, "", 0);
  return [...out].slice(0, limit);
}

/** Same-origin check against both the URL and the Host header, which differ behind local dev proxies. */
export function isSameOrigin(request: Request): boolean | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  try {
    const { host, protocol } = new URL(origin);
    const url = new URL(request.url);
    if (protocol !== url.protocol && url.protocol === "https:") return false;
    return host === url.host || host === request.headers.get("Host");
  } catch {
    return false;
  }
}
