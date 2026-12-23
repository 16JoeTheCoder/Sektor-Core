// @ts-check
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";

export default defineConfig({
  output: "server",
  trailingSlash: "ignore",
  adapter: cloudflare({ imageService: "passthrough", sessionKVBindingName: "KV" }),
  integrations: [react()],
  // CSRF is enforced by the Hono layer for every mutation, including /preview.
  security: { checkOrigin: true },
  vite: { plugins: [tailwindcss()] },
  devToolbar: { enabled: false },
});
