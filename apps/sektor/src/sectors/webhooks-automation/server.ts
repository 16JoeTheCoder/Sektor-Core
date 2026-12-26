/**
 * Tier 2 Code Sector: Webhooks Automation. HTTPS-only, SSRF-guarded, HMAC-SHA256-signed outbound webhooks for
 * page.published, blog.published, stock.low, lead.created and record.written, with delivery history and replay.
 */
import type { Hono, MiddlewareHandler } from "hono";
import { defineCodeSectorServer, webhookInputSchema, type WebhookEvent, type WebhookHook } from "@sektor/core";
import { newId, now, parse, rows } from "../../server/db";
import { deliver, toDelivery, type DeliveryRow } from "../../server/events";
import { ApiException, notFound, readBody, reply, type AppEnv } from "../../server/http";
import { assertPublicHttps } from "../../server/net";
import { base64Url, randomBytes } from "../../server/random";
import { encryptSecret } from "../../server/secrets";
import type { CodeSectorServerHelpers } from "../../server/sectors";

const BASE = "/api/sectors/webhooks-automation";

interface HookRow { id: string; name: string; url: string; events: string; enabled: number; secret_enc: string; secret_prefix: string; created_at: string; updated_at: string }
const toHook = (row: HookRow): WebhookHook => ({
  id: row.id, name: row.name, url: row.url, events: parse(row.events), enabled: row.enabled === 1, secretPrefix: row.secret_prefix, createdAt: row.created_at, updatedAt: row.updated_at,
});

export const webhooksAutomationCodeSector = defineCodeSectorServer<Hono<AppEnv>, CodeSectorServerHelpers>({
  slug: "webhooks-automation",
  tier: "code",
  description: "Event-driven, HMAC-signed outbound webhooks with SSRF guard, delivery history and replay.",
  registerRoutes(app, helpers) {
    const active: MiddlewareHandler<AppEnv> = async (c, next) => {
      if (!(await helpers.getActiveSector(c.env, "webhooks-automation"))) throw notFound("The webhooks-automation sector");
      await next();
    };
    const guard = [helpers.requireAuth, helpers.audited, active] as const;
    const getHook = async (env: Env, id: string) => {
      const row = await env.DB.prepare("SELECT * FROM sektor_webhooks WHERE id = ?1").bind(id).first<HookRow>();
      if (!row) throw notFound("The webhook");
      return row;
    };

    app.get(`${BASE}/hooks`, ...guard, async (c) => {
      const result = await c.env.DB.prepare("SELECT * FROM sektor_webhooks ORDER BY created_at").all<HookRow>();
      return reply(c, "GET /api/sectors/webhooks-automation/hooks", rows<HookRow>(result).map(toHook));
    });

    app.post(`${BASE}/hooks`, ...guard, async (c) => {
      const body = await readBody(c, webhookInputSchema, 8192);
      assertPublicHttps(body.url, "Webhook URL");
      const secret = `whsec_${base64Url(randomBytes(24))}`;
      const id = newId("whk");
      const at = now();
      await c.env.DB.prepare("INSERT INTO sektor_webhooks (id, name, url, events, enabled, secret_enc, secret_prefix, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)")
        .bind(id, body.name, body.url, JSON.stringify([...new Set(body.events)]), body.enabled ? 1 : 0, await encryptSecret(c.env, secret), secret.slice(0, 12), at).run();
      c.set("audit", { action: "webhook.create", target: `webhook:${id}`, keys: { name: body.name, events: body.events } });
      return reply(c, "POST /api/sectors/webhooks-automation/hooks", { ...toHook(await getHook(c.env, id)), secret }, 201);
    });

    app.put(`${BASE}/hooks/:id`, ...guard, async (c) => {
      const body = await readBody(c, webhookInputSchema.partial(), 8192);
      const row = await getHook(c.env, c.req.param("id"));
      if (body.url !== undefined) assertPublicHttps(body.url, "Webhook URL");
      await c.env.DB.prepare("UPDATE sektor_webhooks SET name = ?2, url = ?3, events = ?4, enabled = ?5, updated_at = ?6 WHERE id = ?1")
        .bind(row.id, body.name ?? row.name, body.url ?? row.url, body.events ? JSON.stringify([...new Set(body.events)]) : row.events, body.enabled === undefined ? row.enabled : body.enabled ? 1 : 0, now()).run();
      c.set("audit", { action: "webhook.update", target: `webhook:${row.id}`, keys: body });
      return reply(c, "PUT /api/sectors/webhooks-automation/hooks/:id", toHook(await getHook(c.env, row.id)));
    });

    app.delete(`${BASE}/hooks/:id`, ...guard, async (c) => {
      const row = await getHook(c.env, c.req.param("id"));
      await c.env.DB.batch([
        c.env.DB.prepare("DELETE FROM sektor_webhook_deliveries WHERE hook_id = ?1").bind(row.id),
        c.env.DB.prepare("DELETE FROM sektor_webhooks WHERE id = ?1").bind(row.id),
      ]);
      c.set("audit", { action: "webhook.delete", target: `webhook:${row.id}` });
      return reply(c, "DELETE /api/sectors/webhooks-automation/hooks/:id", { deleted: true });
    });

    app.post(`${BASE}/hooks/:id/test`, ...guard, async (c) => {
      const row = await getHook(c.env, c.req.param("id"));
      const events = parse<WebhookEvent[]>(row.events);
      const event = events[0] ?? "page.published";
      const payload = JSON.stringify({ event, at: now(), test: true, data: { message: "Test delivery from Sektor." } });
      c.set("audit", { action: "webhook.test", target: `webhook:${row.id}` });
      return reply(c, "POST /api/sectors/webhooks-automation/hooks/:id/test", await deliver(c.env, row, event, payload));
    });

    app.get(`${BASE}/deliveries`, ...guard, async (c) => {
      const hookId = c.req.query("hookId") ?? "";
      const result = await c.env.DB.prepare("SELECT * FROM sektor_webhook_deliveries WHERE (?1 = '' OR hook_id = ?1) ORDER BY created_at DESC LIMIT 100").bind(hookId).all<DeliveryRow>();
      return reply(c, "GET /api/sectors/webhooks-automation/deliveries", rows<DeliveryRow>(result).map(toDelivery));
    });

    app.post(`${BASE}/deliveries/:id/replay`, ...guard, async (c) => {
      const original = await c.env.DB.prepare("SELECT * FROM sektor_webhook_deliveries WHERE id = ?1").bind(c.req.param("id")).first<DeliveryRow>();
      if (!original) throw notFound("The delivery");
      const row = await getHook(c.env, original.hook_id);
      if (!row.enabled) throw new ApiException("CONFLICT", "Turn the webhook on before replaying.");
      c.set("audit", { action: "webhook.replay", target: `webhook:${row.id}` });
      return reply(c, "POST /api/sectors/webhooks-automation/deliveries/:id/replay", await deliver(c.env, row, original.event as WebhookEvent, original.payload, original.attempt + 1));
    });
  },
});
