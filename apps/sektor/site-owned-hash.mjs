// v2.4.0: one hash over every site-owned file (sektor.core-files.json siteOwnedPaths), shared by astro.config.mjs
// (compiled into the Worker), scripts/make-release.mjs (signed into each release) and the tests. A direct upgrade runs
// only when the running site's hash equals the pristine hash of the release it is running, so a site with its own
// pages, layouts, sections, styles, schema or custom Sectors is never overwritten by the stock bundle.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Deploy-time files that every site edits for its own account; they are not part of the bundle.
const SKIP = new Set(["apps/sektor/wrangler.jsonc", "apps/sektor/sektor.seed.json"]);

export function siteOwnedHash(repoRoot) {
  const manifest = JSON.parse(readFileSync(join(repoRoot, "sektor.core-files.json"), "utf8"));
  const walk = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((name) => { const p = join(dir, name); return statSync(p).isDirectory() ? walk(p) : [p]; }) : []);
  const files = new Set();
  for (const pattern of manifest.siteOwnedPaths ?? []) {
    if (pattern.endsWith("/**")) for (const file of walk(join(repoRoot, pattern.slice(0, -3)))) files.add(relative(repoRoot, file).split("\\").join("/"));
    else if (existsSync(join(repoRoot, pattern))) files.add(pattern);
  }
  const hash = createHash("sha256");
  for (const file of [...files].filter((f) => !SKIP.has(f)).sort()) hash.update(file).update("\0").update(readFileSync(join(repoRoot, file))).update("\0");
  return hash.digest("hex");
}
