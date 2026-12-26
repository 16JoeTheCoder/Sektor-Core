# Decisions

- **2026-12-26, sync to Sektor v2.4.0.** Core paths were pulled from Sektor v2.4.0 with the upgrade workflow's own core-path step (the same step a site runs), so this template is exactly what an upgraded site looks like. Site-owned files (schema, seed, wrangler.jsonc, pages, layouts, styles, sections, custom Sectors) were kept as they were.
- **Three site-level additions on top of the core paths.** `.github/workflows/sektor-upgrade.yml` (the v2.3.0 fix, which open PR #1 also carries, so #1 can be closed after this merges), `apps/sektor/site-owned-hash.mjs` plus its `define` in `astro.config.mjs` (without it the experimental direct upgrade refuses this site, which is safe but not useful), and version 2.4.0 in both package.json files.
- **Starter smoke updated** for 19 Sectors and v2.4.0; the release check now accepts any upstream latest from 2.4.0 on, so it does not break at the next release.
- **Not added:** Sektor's own landing fonts and pages (site-owned there), its test suites (they target the official site's content) and the root docs. The agent docs pack ships inside a core path (`server/kb/docs-pack.md`).
