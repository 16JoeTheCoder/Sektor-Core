# Log

## 2026-12-26 — sync to Sektor v2.4.0
- Ran the `sektor-upgrade.yml` core-path block against a local v2.4.0 tag of Sektor main (e58b9b2 tree): 20 core paths pulled, `sectors/custom` seeded only if missing, boundary check passed, 167 files changed.
- `corepack pnpm install --frozen-lockfile` OK, `corepack pnpm -r typecheck` 0 errors, `corepack pnpm -r build` OK, `node tests/starter.smoke.mjs` 7/7.
