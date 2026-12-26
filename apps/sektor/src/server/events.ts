/**
 * Event bus for the Webhooks Automation Sector. Core code calls `emitEvent` after page publishes, lead submissions,
 * record writes and low stock; it is a no-op unless the Sector is installed and a hook subscribes to the event.
 */
import { APP_VERSION, WEBHOOK_EVENTS, type WebhookDelivery, type WebhookEvent } from "@sektor/core";
import { newId, now, rows } from "./db";
import { defer, type AppContext } from "./http";
import { hmacSha256Hex, safeFetch } from "./net";
import { decryptSecret } from "./secrets";

interface HookRow { id: string; name: string; url: string; events: string; enabled: number; secret_enc: string; secret_prefix: string; created_at: string; updated_at: string }
export interface DeliveryRow { id: string; hook_id: string; event: string; status: string; http_status: number | null; signature: string; duration_ms: number; error: string; payload: string; attempt: number; created_at: string }

export const toDelivery = (row: DeliveryRow): WebhookDelivery => ({
  id: row.id, hookId: row.hook_id, event: row.event as WebhookEvent, status: row.status as WebhookDelivery["status"], httpStatus: row.http_status,
  signature: row.signature, durationMs: row.duration_ms, error: row.error, payload: row.payload, attempt: row.attempt, createdAt: row.created_at,
});

async function webhooksActive(env: Env): Promise<boolean> {
  const row = await env.DB.prepare("SELECT enabled, archived FROM sektor_sector_installs WHERE slug = 'webhooks-automation'").first<{ enabled: number; archived: number }>();
  return row?.enabled === 1 && row.archived === 0;
}

/** Signs and sends one payload to one hook, records the delivery and returns it. Never throws. */
export async function deliver(env: Env, hook: Pick<HookRow, "id" | "url" | "secret_enc">, event: WebhookEvent, payload: string, attempt = 1): Promise<WebhookDelivery> {
  const started = Date.now();
  const id = newId("dlv");
  let status: WebhookDelivery["status"] = "failed";
  let httpStatus: number | null = null;
  let error = "";
  let signature = "";
  try {
    const secret = await decryptSecret(env, hook.secret_enc);
    signature = `sha256=${await hmacSha256Hex(secret, payload)}`;
    const response = await safeFetch(hook.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": `Sektor-Webhooks/${APP_VERSION}`, "X-Sektor-Event": event, "X-Sektor-Delivery": id, "X-Sektor-Signature": signature },
      body: payload,
    });
    httpStatus = response.status;
    status = response.ok ? "delivered" : "failed";
    if (!response.ok) error = `Endpoint answered ${response.status}.`;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    status = /SSRF|HTTPS|blocked|private|loopback|bare IP|public/i.test(message) ? "blocked" : "failed";
    error = message.slice(0, 300);
  }
  const at = now();
  const durationMs = Date.now() - started;
  await env.DB.prepare(`INSERT INTO sektor_webhook_deliveries (id, hook_id, event, status, http_status, signature, duration_ms, error, payload, attempt, created_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`).bind(id, hook.id, event, status, httpStatus, signature, durationMs, error, payload, attempt, at).run();
  return { id, hookId: hook.id, event, status, httpStatus, signature, durationMs, error, payload, attempt, createdAt: at };
}

/** Dispatches `event` to every enabled, subscribed hook. Payloads never include secrets. */
export async function emitEvent(env: Env, event: WebhookEvent, data: Record<string, unknown>): Promise<number> {
  if (!(WEBHOOK_EVENTS as readonly string[]).includes(event) || !(await webhooksActive(env))) return 0;
  const result = await env.DB.prepare("SELECT * FROM sektor_webhooks WHERE enabled = 1").all<HookRow>();
  const hooks = rows<HookRow>(result).filter((hook) => (JSON.parse(hook.events) as string[]).includes(event));
  if (!hooks.length) return 0;
  const payload = JSON.stringify({ event, at: now(), data });
  await Promise.all(hooks.map((hook) => deliver(env, hook, event, payload)));
  return hooks.length;
}

/** Fire-and-forget variant for request handlers. */
export function emitAfter(c: AppContext, event: WebhookEvent, data: Record<string, unknown>): void {
  defer(c, emitEvent(c.env, event, data));
}
