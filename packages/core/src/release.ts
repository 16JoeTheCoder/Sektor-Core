/**
 * v2.4.0 signed releases for the direct (no GitHub, no CLI) upgrade path. A release is a small manifest plus one file
 * per Worker module and per static asset. The manifest is signed with Ed25519 by the release workflow; the site checks
 * the signature against the public keys compiled into the version it is running, so a release can only be trusted by
 * a build that already trusted its key. Browser- and Worker-safe (WebCrypto only).
 */
import { z } from "zod";
import { compareSemver } from "./versions";


/** Public keys that may sign releases, by key id. The owner generates the key pair; only the public half lives here. */
export const RELEASE_PUBLIC_KEYS: Record<string, string> = {
  // "2026-12": "<base64 raw Ed25519 public key>", added by the maintainer after running scripts/make-release.mjs --keygen
};
/** Key ids that must never be trusted again, even if a later build re-adds them by mistake. */
export const REVOKED_KEY_IDS: readonly string[] = [];
/** Hosts a release file may be fetched from (GitHub release downloads redirect to these). */
export const RELEASE_HOSTS = ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"] as const;
export const RELEASE_REPO = "16JoeTheCoder/Sektor";

const sha = z.string().regex(/^[0-9a-f]{64}$/);
/** `name` is the Worker module name; `file` is the flat download name (GitHub release assets cannot contain "/"). */
export const releaseFileSchema = z.strictObject({ name: z.string().regex(/^[A-Za-z0-9._/-]{1,200}$/), file: z.string().regex(/^[A-Za-z0-9._-]{1,200}$/).optional(), sha256: sha, size: z.number().int().min(0).max(20 * 1024 * 1024), type: z.string().max(80) });
export const releaseAssetSchema = z.strictObject({ path: z.string().regex(/^\/[^\s?#]{0,300}$/), file: z.string().regex(/^[A-Za-z0-9._/-]{1,200}$/), sha256: sha, cfHash: z.string().regex(/^[0-9a-f]{32}$/), size: z.number().int().min(0).max(25 * 1024 * 1024) });
export const signedReleaseManifestSchema = z.strictObject({
  format: z.literal(1),
  repo: z.string().max(120),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  /** Oldest running version allowed to take this release directly. */
  minFrom: z.string().regex(/^\d+\.\d+\.\d+$/),
  schemaVersion: z.string().regex(/^\d+$/),
  mainModule: z.string().max(200),
  compatibilityDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  compatibilityFlags: z.array(z.string().max(80)).max(20),
  /** Hash of the site-owned files (custom Sectors) in a pristine build; a site whose own hash differs has custom code. */
  pristineSiteOwnedHash: z.string().max(64),
  modules: z.array(releaseFileSchema).min(1).max(60),
  assets: z.array(releaseAssetSchema).max(900),
  /** Contents of the assets `_headers` file, sent as asset config rather than uploaded as a file. */
  assetHeaders: z.string().max(16_384).optional(),
  createdAt: z.string().max(40),
  keyId: z.string().max(40),
});
export type SignedReleaseManifest = z.infer<typeof signedReleaseManifestSchema>;
export const signedReleaseSchema = z.strictObject({ manifest: signedReleaseManifestSchema, signature: z.string().max(200) });
export type SignedRelease = z.infer<typeof signedReleaseSchema>;

/** Stable JSON with sorted keys: the exact bytes that are signed. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const fromB64 = (b64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));

/** Signature and key checks only (no version direction): used to read the pristine hash of the running release. */
export async function verifyReleaseSignature(raw: unknown, extraKeys: Record<string, string> = {}): Promise<ReleaseCheck> {
  const parsed = signedReleaseSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "The release manifest is malformed." };
  const { manifest, signature } = parsed.data;
  if (REVOKED_KEY_IDS.includes(manifest.keyId)) return { ok: false, reason: `Release key ${manifest.keyId} has been revoked.` };
  const key = RELEASE_PUBLIC_KEYS[manifest.keyId] ?? extraKeys[manifest.keyId];
  if (!key) return { ok: false, reason: `This build does not trust release key "${manifest.keyId}".` };
  try {
    const pub = await crypto.subtle.importKey("raw", fromB64(key), { name: "Ed25519" }, false, ["verify"]);
    const valid = await crypto.subtle.verify({ name: "Ed25519" }, pub, fromB64(signature), new TextEncoder().encode(canonicalJson(manifest)));
    return valid ? { ok: true, manifest } : { ok: false, reason: "The release signature does not match." };
  } catch { return { ok: false, reason: "The release signature does not match." }; }
}

export type ReleaseCheck = { ok: true; manifest: SignedReleaseManifest } | { ok: false; reason: string };

/**
 * Verifies schema, key, signature, repo and version direction. `extraKeys` is only for the mocked test environment.
 * Never downgrades and never re-applies the running version.
 */
export async function verifyRelease(raw: unknown, running: string, extraKeys: Record<string, string> = {}): Promise<ReleaseCheck> {
  const parsed = signedReleaseSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "The release manifest is malformed." };
  const { manifest, signature } = parsed.data;
  if (REVOKED_KEY_IDS.includes(manifest.keyId)) return { ok: false, reason: `Release key ${manifest.keyId} has been revoked.` };
  const key = RELEASE_PUBLIC_KEYS[manifest.keyId] ?? extraKeys[manifest.keyId];
  if (!key) return { ok: false, reason: `This build does not trust release key "${manifest.keyId}". Upgrade with the CLI or GitHub instead.` };
  if (manifest.repo !== RELEASE_REPO && !extraKeys[manifest.keyId]) return { ok: false, reason: "The release was not built from the Sektor repository." };
  let valid = false;
  try {
    const pub = await crypto.subtle.importKey("raw", fromB64(key), { name: "Ed25519" }, false, ["verify"]);
    valid = await crypto.subtle.verify({ name: "Ed25519" }, pub, fromB64(signature), new TextEncoder().encode(canonicalJson(manifest)));
  } catch { valid = false; }
  if (!valid) return { ok: false, reason: "The release signature does not match. Nothing was changed." };
  if (compareSemver(manifest.version, running) <= 0) return { ok: false, reason: `v${manifest.version} is not newer than v${running}.` };
  if (compareSemver(running, manifest.minFrom) < 0) return { ok: false, reason: `v${manifest.version} needs v${manifest.minFrom} or later first. Use the CLI or GitHub for this step.` };
  return { ok: true, manifest };
}

/** True when a redirect target is a host releases may come from. */
export function releaseHostAllowed(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (RELEASE_HOSTS as readonly string[]).includes(u.hostname);
  } catch { return false; }
}
