# sektor-core

Private standalone starter template for a Sektor site: one Cloudflare Worker serving an Astro public site, React admin, API, MCP server, D1, KV and R2. Core engine files stay byte-identical to [16JoeTheCoder/Sektor](https://github.com/16JoeTheCoder/Sektor) so 1-click auto-updates never touch your content or styling.

## Quick Start

1. Click **Use this template** to create your private site repository.
2. Create D1, KV and R2 resources in Cloudflare and paste their IDs into `apps/sektor/wrangler.jsonc` (`REPLACE_WITH_D1_ID`, `REPLACE_WITH_KV_ID`, `my-sektor-media`).
3. Install and build:
   ```bash
   corepack pnpm install
   corepack pnpm -r typecheck
   corepack pnpm -r build
   ```
4. Deploy the Worker:
   ```bash
   corepack pnpm --filter @sektor/app exec wrangler deploy
   ```
5. Open `https://<your-worker>/admin` to create the owner account and claim the site.
6. Edit your site content in `apps/sektor/sektor.schema.json`, `sektor.seed.json`, pages, components and `site.css`.
7. Run the smoke test locally: `corepack pnpm test`.
8. Future core updates come from **Settings → Versions** in the admin (or the **Sektor Core Upgrade** GitHub Action), using `16JoeTheCoder/Sektor` releases.

All files listed in `sektor.core-files.json` (`corePaths`) are overwritten on upgrades; `siteOwnedPaths` (your schema, seed, pages, components, layouts, styles and Sectors) are always preserved.
