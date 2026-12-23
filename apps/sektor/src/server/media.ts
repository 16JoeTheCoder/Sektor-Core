/** Media library on R2: identified by content, deduplicated by SHA-256, served immutable. */
import type { Hono } from "hono";
import {
  inspectSvg, isMediaKey, mediaKey, mediaUpdateSchema, MEDIA_LIMITS, mimeFromKey, parseImage, sha256Hex,
  type MediaAsset, type RouteRes,
} from "@sektor/core";
import { newId, now, parse } from "./db";
import { ApiException, notFound, readBody, readBytes, reply, type AppContext, type AppEnv } from "./http";

interface MediaRow {
  id: string; r2_key: string; content_hash: string; filename: string; mime: string; bytes: number; width: number; height: number; focal_x: number; focal_y: number;
  alt: string; tags: string; created_at: string; used_pages: string; used_posts: string;
}

/** Keys are 32 hex characters, so a plain substring search finds every reference and nothing else. */
const SELECT = `SELECT m.*,
  (SELECT json_group_array(p.slug) FROM sektor_pages p WHERE instr(p.draft_sections, m.r2_key) OR instr(p.live_sections, m.r2_key) OR instr(p.seo, m.r2_key) OR instr(p.live_seo, m.r2_key)) AS used_pages,
  (SELECT json_group_array('blog/' || b.slug) FROM sektor_blog_posts b WHERE instr(b.body, m.r2_key) OR instr(COALESCE(b.cover, ''), m.r2_key) OR instr(b.seo, m.r2_key)) AS used_posts
  FROM sektor_media m`;

const toAsset = (row: MediaRow): MediaAsset => ({
  id: row.id, r2Key: row.r2_key, url: `/media/${row.r2_key}`, contentHash: row.content_hash, filename: row.filename, mime: row.mime, bytes: row.bytes,
  width: row.width, height: row.height, aspectRatio: row.width && row.height ? Math.round((row.width / row.height) * 10_000) / 10_000 : 0,
  focalX: row.focal_x, focalY: row.focal_y, alt: row.alt, tags: parse(row.tags), usedIn: [...parse<string[]>(row.used_pages), ...parse<string[]>(row.used_posts)], createdAt: row.created_at,
});

async function getAsset(env: Env, id: string): Promise<MediaAsset> {
  const row = await env.DB.prepare(`${SELECT} WHERE m.id = ?1`).bind(id).first<MediaRow>();
  if (!row) throw notFound("The file");
  return toAsset(row);
}

export async function listMedia(env: Env, limit = 500): Promise<RouteRes<"GET /api/media">> {
  const [{ results }, total] = await Promise.all([
    env.DB.prepare(`${SELECT} ORDER BY m.created_at DESC, m.id LIMIT ?1`).bind(limit).all<MediaRow>(),
    env.DB.prepare("SELECT COALESCE(SUM(bytes), 0) AS bytes FROM sektor_media").first<{ bytes: number }>(),
  ]);
  return { assets: results.map(toAsset), totalBytes: total?.bytes ?? 0, quotaBytes: MEDIA_LIMITS.freeQuotaBytes };
}

function cleanFilename(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  // Quotes, angle brackets and control characters have no place in a name shown in the admin.
  return base.replace(/[\u0000-\u001f\u007f<>"']/g, "").trim().slice(0, 160) || "upload";
}

async function readUpload(c: AppContext): Promise<{ bytes: Uint8Array<ArrayBuffer>; filename: string; alt: string }> {
  const type = c.req.header("Content-Type") ?? "";
  const tooLarge = new ApiException("TOO_LARGE", `Files can be up to ${MEDIA_LIMITS.maxBytes / 1024 ** 2} MB.`);
  if (type.toLowerCase().startsWith("multipart/form-data")) {
    // Room for the multipart boundaries and the alt field on top of the file itself.
    const body = await readBytes(c.req.raw, MEDIA_LIMITS.maxBytes + 16_384);
    let form: FormData;
    try {
      form = await new Response(body, { headers: { "Content-Type": type } }).formData();
    } catch {
      throw new ApiException("BAD_REQUEST", "The upload could not be read.");
    }
    const file = form.get("file");
    if (!(file instanceof File)) throw new ApiException("BAD_REQUEST", 'Send the image in a form field named "file".');
    if (file.size > MEDIA_LIMITS.maxBytes) throw tooLarge;
    const alt = form.get("alt");
    return { bytes: new Uint8Array(await file.arrayBuffer()), filename: cleanFilename(file.name), alt: typeof alt === "string" ? alt.trim().slice(0, 300) : "" };
  }
  let filename = c.req.header("X-Filename") ?? "upload";
  try {
    filename = decodeURIComponent(filename);
  } catch {
    // Not percent-encoded; use the header as sent.
  }
  return { bytes: await readBytes(c.req.raw, MEDIA_LIMITS.maxBytes), filename: cleanFilename(filename), alt: "" };
}

const immutable = "public, max-age=31536000, immutable";

/** GET /media/:key, open to everyone. */
export function registerMediaFiles(app: Hono<AppEnv>): void {
  app.get("/media/:key", async (c) => {
    const key = c.req.param("key");
    const missing = () => c.text("Not found", 404, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    if (!isMediaKey(key)) return missing();
    const etag = `"${key.slice(0, 32)}"`;
    const headers: Record<string, string> = { ETag: etag, "Cache-Control": immutable, "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-site" };
    const mime = mimeFromKey(key);
    if (mime === "image/svg+xml") headers["Content-Security-Policy"] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    const known = (c.req.header("If-None-Match") ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, ""));
    if (known.includes(etag)) return new Response(null, { status: 304, headers });
    const object = await c.env.MEDIA.get(key);
    if (!object) return missing();
    return new Response(object.body as unknown as ReadableStream, { headers: { ...headers, "Content-Type": mime, "Content-Length": String(object.size) } });
  });
}

export function registerMedia(app: Hono<AppEnv>): void {
  app.get("/api/media", async (c) => reply(c, "GET /api/media", await listMedia(c.env)));

  app.post("/api/media", async (c) => {
    const { bytes, filename, alt } = await readUpload(c);
    if (bytes.byteLength === 0) throw new ApiException("BAD_REQUEST", "The file is empty.");
    const info = parseImage(bytes);
    if (!info) throw new ApiException("UNSUPPORTED_MEDIA", "Upload a PNG, JPEG, WebP, GIF, AVIF or SVG image.");
    if (info.mime === "image/svg+xml") {
      const problem = inspectSvg(bytes);
      if (problem) throw new ApiException("UNSUPPORTED_MEDIA", `${problem} Export a plain SVG and try again.`);
    }
    const hash = await sha256Hex(bytes);
    const existing = () => c.env.DB.prepare(`${SELECT} WHERE m.content_hash = ?1`).bind(hash).first<MediaRow>();
    const duplicate = await existing();
    if (duplicate) return reply(c, "POST /api/media", { asset: toAsset(duplicate), deduped: true });
    const key = mediaKey(hash, info.mime);
    // The object goes first: a row must never point at a file that is not there.
    await c.env.MEDIA.put(key, bytes, { httpMetadata: { contentType: info.mime, cacheControl: immutable } });
    const id = newId("med");
    const result = await c.env.DB.prepare(`INSERT INTO sektor_media (id, r2_key, content_hash, filename, mime, bytes, width, height, alt, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10) ON CONFLICT DO NOTHING`)
      .bind(id, key, hash, filename, info.mime, bytes.byteLength, info.width, info.height, alt, now()).run();
    const row = await existing();
    if (!row) throw new ApiException("INTERNAL", "The upload was not recorded.");
    const deduped = result.meta.changes === 0;
    if (!deduped) c.set("audit", { action: "media.upload", target: `media:${row.id}` });
    return reply(c, "POST /api/media", { asset: toAsset(row), deduped }, deduped ? 200 : 201);
  });

  app.put("/api/media/:id", async (c) => {
    const id = c.req.param("id");
    const body = await readBody(c, mediaUpdateSchema, 16_384);
    const result = await c.env.DB.prepare(`UPDATE sektor_media SET focal_x = COALESCE(?2, focal_x), focal_y = COALESCE(?3, focal_y), alt = COALESCE(?4, alt),
      tags = COALESCE(?5, tags), filename = COALESCE(?6, filename) WHERE id = ?1`)
      .bind(id, body.focalX ?? null, body.focalY ?? null, body.alt ?? null, body.tags ? JSON.stringify(body.tags) : null, body.filename ? cleanFilename(body.filename) : null).run();
    if (!result.meta.changes) throw notFound("The file");
    c.set("audit", { action: "media.update", target: `media:${id}`, keys: body });
    return reply(c, "PUT /api/media/:id", await getAsset(c.env, id));
  });

  app.delete("/api/media/:id", async (c) => {
    const asset = await getAsset(c.env, c.req.param("id"));
    if (asset.usedIn.length && c.req.query("force") !== "1") {
      throw new ApiException("CONFLICT", `This file is used in ${asset.usedIn.join(", ")}.`, asset.usedIn);
    }
    await c.env.DB.prepare("DELETE FROM sektor_media WHERE id = ?1").bind(asset.id).run();
    await c.env.MEDIA.delete(asset.r2Key);
    c.set("audit", { action: "media.delete", target: `media:${asset.id}` });
    return reply(c, "DELETE /api/media/:id", { deleted: true });
  });
}
