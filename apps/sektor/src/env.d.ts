import type { D1Database, Fetcher, KVNamespace, R2Bucket } from "@cloudflare/workers-types";

declare global {
  /** Bindings declared in wrangler.jsonc. */
  interface Env {
    DB: D1Database;
    KV: KVNamespace;
    MEDIA: R2Bucket;
    ASSETS: Fetcher;
    SEKTOR_PBKDF2_ITERS?: string;
  }
}
