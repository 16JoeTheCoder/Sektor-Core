/**
 * Tier 2 Code Sector: Lead Forms.
 * Provides hardened public quote/contact intake with honeypot spam guard, sliding-window rate limiting,
 * SSRF-protected HTTPS webhook forwarding, and authenticated inbox status triage.
 */
import type { Hono } from "hono";
import {
  APP_VERSION, defineCodeSectorServer, leadFormStatusUpdateSchema, leadFormSubmitSchema, validateWebhookUrl,
  type LeadFormSubmission,
} from "@sektor/core";
import { emitEvent } from "../../server/events";
import { defer, type AppEnv } from "../../server/http";
import { safeFetch } from "../../server/net";
import type { CodeSectorServerHelpers } from "../../server/sectors";

export { validateWebhookUrl };

const WINDOW_MS = 60_000;
const rateBuckets = new Map<string, number[]>();

function clientKey(request: Request): string {
  const cf = request.headers.get("CF-Connecting-IP")?.trim();
  if (cf) return cf;
  const fwd = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  if (fwd) return fwd;
  return "local";
}

function checkRateLimit(key: string, maxPerMin: number): boolean {
  const limit = Math.max(1, Math.min(1000, Math.floor(maxPerMin)));
  const current = Date.now();
  const cutoff = current - WINDOW_MS;
  const recent = (rateBuckets.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= limit) {
    rateBuckets.set(key, recent);
    return false;
  }
  recent.push(current);
  rateBuckets.set(key, recent);
  if (rateBuckets.size > 1000) {
    for (const [bucketKey, timestamps] of rateBuckets) {
      if (timestamps.every((ts) => ts <= cutoff)) rateBuckets.delete(bucketKey);
    }
  }
  return true;
}

export const leadFormsCodeSector = defineCodeSectorServer<Hono<AppEnv>, CodeSectorServerHelpers>({
  slug: "lead-forms",
  tier: "code",
  description: "Hardened quote & contact form endpoint with honeypot guard, sliding-window rate limit, HTTPS SSRF-safe webhook forwarding, and inbox triage.",
  registerRoutes(app, helpers) {
    // Public submission endpoint — returns 404 when lead-forms is not installed/enabled.
    app.post("/api/sectors/lead-forms/submit", async (c) => {
      const sector = await helpers.getActiveSector(c.env, "lead-forms");
      if (!sector) {
        throw helpers.notFound("The lead-forms sector");
      }

      const body = await helpers.readBody(c, leadFormSubmitSchema, 32_768);
      if (typeof body.website === "string" && body.website.trim().length > 0) {
        throw new helpers.ApiException("BAD_REQUEST", "Spam submission rejected.");
      }

      const rawLimit = Number(sector.config.rateLimitPerMin ?? 10);
      const rateLimitPerMin = Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 10;
      if (!checkRateLimit(clientKey(c.req.raw), rateLimitPerMin)) {
        throw new helpers.ApiException("RATE_LIMITED", "Too many submissions. Please wait a minute and try again.");
      }

      const id = helpers.newId("rec");
      const createdAt = helpers.now();
      const data = {
        name: body.name.trim(),
        email: body.email.trim().toLowerCase(),
        company: body.company?.trim() ?? "",
        phone: body.phone?.trim() ?? "",
        subject: body.subject?.trim() ?? "",
        message: body.message.trim(),
        sourcePath: body.sourcePath?.trim() ?? "/",
        leadStatus: "new" as const,
      };

      await c.env.DB.batch([
        c.env.DB.prepare(
          "INSERT INTO sektor_module_records (id, module_slug, data, rev, status, updated_at) VALUES (?1, 'lead-forms', ?2, 1, 'published', ?3)",
        ).bind(id, JSON.stringify(data), createdAt),
        helpers.bumpVersion(c.env),
      ]);

      let webhookDelivered = false;
      const webhookUrl = typeof sector.config.webhookUrl === "string" ? sector.config.webhookUrl.trim() : "";
      if (webhookUrl) {
        const validation = validateWebhookUrl(webhookUrl);
        if (validation.ok) {
          try {
            const response = await safeFetch(webhookUrl, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "User-Agent": `Sektor-LeadForms/${APP_VERSION}`,
              },
              body: JSON.stringify({ id, createdAt, sector: "lead-forms", ...data }),
            }, 5000, "Webhook URL");
            webhookDelivered = response.ok;
          } catch {
            webhookDelivered = false;
          }
        }
      }

      defer(c, emitEvent(c.env, "lead.created", { id, name: data.name, email: data.email, company: data.company, subject: data.subject, sourcePath: data.sourcePath }));
      const submission: LeadFormSubmission = {
        id,
        status: "new",
        createdAt,
        webhookDelivered,
      };
      return helpers.reply(c, "POST /api/sectors/lead-forms/submit", submission, 201);
    });

    // Authenticated inbox status triage (owner/editor; viewers receive 403 via requireAuth + explicit guard).
    app.patch("/api/sectors/lead-forms/submissions/:id", helpers.requireAuth, helpers.audited, async (c) => {
      const principal = c.get("principal");
      if (principal.role === "viewer") {
        throw new helpers.ApiException("FORBIDDEN", "Viewers cannot update lead submission status.");
      }
      const id = c.req.param("id");
      const body = await helpers.readBody(c, leadFormStatusUpdateSchema, 4096);
      const row = await c.env.DB.prepare(
        "SELECT * FROM sektor_module_records WHERE id = ?1 AND module_slug = 'lead-forms'",
      ).bind(id).first<{ id: string; module_slug: string; data: string; rev: number; status: "draft" | "published"; updated_at: string }>();

      if (!row) throw helpers.notFound("The lead submission");

      const currentData = helpers.parse<Record<string, unknown>>(row.data);
      const nextData = { ...currentData, leadStatus: body.status };
      const nextRev = row.rev + 1;
      const at = helpers.now();

      await c.env.DB.batch([
        c.env.DB.prepare(
          "UPDATE sektor_module_records SET data = ?2, rev = ?3, updated_at = ?4 WHERE id = ?1 AND module_slug = 'lead-forms'",
        ).bind(id, JSON.stringify(nextData), nextRev, at),
        helpers.bumpVersion(c.env),
      ]);

      c.set("audit", { action: "lead_forms.status", target: `module:lead-forms/${id}`, keys: body });
      return helpers.reply(c, "PATCH /api/sectors/lead-forms/submissions/:id", {
        id,
        moduleSlug: "lead-forms",
        data: nextData,
        _rev: nextRev,
        status: row.status,
        updatedAt: at,
      });
    });
  },
});
