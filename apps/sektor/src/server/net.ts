/** Outbound HTTP for webhooks, stock connectors and BYOK model calls: HTTPS only, SSRF-guarded, time-boxed, no redirects. */
import { validateWebhookUrl } from "@sektor/core";
import { ApiException } from "./http";

/** Throws BAD_REQUEST (400) when a URL is not a public HTTPS address. */
export function assertPublicHttps(url: string, what = "URL"): void {
  const check = validateWebhookUrl(url);
  if (!check.ok) throw new ApiException("BAD_REQUEST", check.reason.replace(/^Webhook URL/, what).replace(/^Webhook/, what));
}

/**
 * fetch() after the SSRF check, with a hard timeout and `redirect: "manual"`.
 * Workers reject the "error" redirect mode ("Invalid redirect value"), so 3xx answers are refused here instead:
 * a redirect could bounce the request into a private range.
 */
export async function safeFetch(url: string, init: RequestInit = {}, timeoutMs = 5000, what = "URL"): Promise<Response> {
  assertPublicHttps(url, what);
  const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new ApiException("BAD_REQUEST", "Upstream returned an unexpected redirect (3xx), which is blocked for SSRF safety.");
  }
  return response;
}

const enc = new TextEncoder();
/** Lowercase hex HMAC-SHA256 of `body` with `secret`. */
export async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  let hex = "";
  for (const byte of signature) hex += byte.toString(16).padStart(2, "0");
  return hex;
}
