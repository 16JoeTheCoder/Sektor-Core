// @ts-check
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { fileURLToPath } from "node:url";
import { siteOwnedHash } from "./site-owned-hash.mjs";

// v2.4.0: hash of every site-owned file. A direct upgrade refuses unless it equals the pristine hash of the release
// this site runs, because replacing the bundle would remove the site's own pages, sections or code.
const SITE_OWNED_HASH = siteOwnedHash(fileURLToPath(new URL("../..", import.meta.url)));

export default defineConfig({
  output: "server",
  trailingSlash: "ignore",
  adapter: cloudflare({ imageService: "passthrough", sessionKVBindingName: "KV" }),
  integrations: [react()],
  // CSRF is enforced by the Hono layer for every mutation, including /preview.
  security: { checkOrigin: true },
  vite: { plugins: [tailwindcss()], define: { __SEKTOR_SITE_OWNED_HASH__: JSON.stringify(SITE_OWNED_HASH) } },
  devToolbar: { enabled: false },
});
