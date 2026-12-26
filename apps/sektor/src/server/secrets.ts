/** AES-GCM secret storage shared by the updater, LLM profiles, stock connectors and webhooks. Plaintext never leaves. */
import { randomBytes, toBase64 } from "./random";

/** Optional string bindings read through one helper so every module trims and defaults the same way. */
export interface SektorEnvVars {
  SEKTOR_RELEASE_MANIFEST_URL?: string;
  SEKTOR_MOCK_LATEST_VERSION?: string;
  SEKTOR_ENCRYPTION_KEY?: string;
  SEKTOR_MOCK_LLM?: string;
  SEKTOR_MOCK_SYNC?: string;
  SEKTOR_MOCK_GITHUB?: string;
  /** v2.4.0: deterministic fake embeddings and an in-isolate vector store, for tests. */
  SEKTOR_MOCK_AI?: string;
  /** v2.4.0: fake Cloudflare API for the direct upgrade engine, for tests. */
  SEKTOR_MOCK_CF?: string;
  /** v2.4.0: test-only extra release public key (base64 raw Ed25519), accepted only with SEKTOR_MOCK_CF=1. */
  SEKTOR_TEST_RELEASE_KEY?: string;
  /** Mock mode only: where the fixture release is served (e.g. http://127.0.0.1:8799). */
  SEKTOR_RELEASE_BASE?: string;
  /** v2.4.0: override the embedding model id. */
  SEKTOR_EMBED_MODEL?: string;
}
export const envString = (env: Env, key: keyof SektorEnvVars): string | undefined =>
  (env as Env & SektorEnvVars)[key]?.trim() || undefined;
export const envFlag = (env: Env, key: keyof SektorEnvVars): boolean => envString(env, key) === "1";


const fromBase64 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

const toHex = (bytes: Uint8Array): string => {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
};

const fromHex = (hex: string): Uint8Array<ArrayBuffer> => {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
};

/**
 * Isolate cache of imported keys. The env secret is keyed by its own text; the D1 fallback key never changes once
 * written, so it is keyed by the database binding. Warm isolates do no D1 read and no importKey per call.
 */
const envKeyCache = new Map<string, { key: CryptoKey; hardened: boolean }>();
const dbKeyCache = new WeakMap<object, { key: CryptoKey; hardened: boolean }>();

async function getEncryptionKey(env: Env): Promise<{ key: CryptoKey; hardened: boolean }> {
  const configured = envString(env, "SEKTOR_ENCRYPTION_KEY");
  if (configured) {
    const hit = envKeyCache.get(configured);
    if (hit) return hit;
    const imported = await importEnvKey(configured);
    envKeyCache.clear();
    envKeyCache.set(configured, imported);
    return imported;
  }
  const hit = dbKeyCache.get(env.DB);
  if (hit) return hit;
  const imported = await importDbKey(env);
  dbKeyCache.set(env.DB, imported);
  return imported;
}

async function importEnvKey(configured: string): Promise<{ key: CryptoKey; hardened: boolean }> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(configured));
  const key = await crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, hardened: true };
}

async function importDbKey(env: Env): Promise<{ key: CryptoKey; hardened: boolean }> {
  let row = await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'updater_enc_key'").first<{ value: string }>();
  if (!row?.value || !/^[a-f0-9]{64}$/i.test(row.value)) {
    const generated = toHex(randomBytes(32));
    await env.DB.prepare(
      "INSERT OR IGNORE INTO sektor_meta (key, value) VALUES ('updater_enc_key', ?1)",
    ).bind(generated).run();
    row = await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'updater_enc_key'").first<{ value: string }>();
  }
  if (!row?.value) throw new Error("The encryption key could not be stored.");
  const keyBytes = fromHex(row.value);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { key, hardened: false };
}

export async function encryptSecret(env: Env, plaintext: string): Promise<string> {
  if (!plaintext) return "";
  const { key } = await getEncryptionKey(env);
  const iv = randomBytes(12);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plaintext)),
  );
  const combined = new Uint8Array(iv.byteLength + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(ciphertext, iv.byteLength);
  return `v1:${toBase64(combined)}`;
}

export async function decryptSecret(env: Env, stored: string): Promise<string> {
  if (!stored || !stored.startsWith("v1:")) return "";
  const { key } = await getEncryptionKey(env);
  const combined = fromBase64(stored.slice(3));
  if (combined.byteLength <= 12) return "";
  const iv = combined.slice(0, 12);
  const ciphertext = combined.slice(12);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  return new TextDecoder().decode(plain);
}


/** Last four characters for display, e.g. "…a1b2". Never more. */
export function secretHint(secret: string): string {
  const clean = secret.trim();
  return clean.length >= 8 ? `…${clean.slice(-4)}` : "…";
}
