import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { APP_VERSION, parseSemver, type RouteRes } from "@sektor/core";
import { CliError, createClient, pass, warn, type Args } from "../cli";

export async function upgrade(args: Args): Promise<number> {
  const to = args.flags.get("to");
  if (to && !parseSemver(to)) {
    throw new CliError(`Invalid semver version "${to}" for --to.`);
  }

  const hasRemote = Boolean(args.flags.get("url") ?? process.env.SEKTOR_URL);
  const hasToken = Boolean(args.flags.get("token") ?? process.env.SEKTOR_TOKEN);

  if (hasRemote && hasToken) {
    const client = createClient(args);
    const payload = {
      ...(to ? { targetVersion: to } : {}),
      ...(args.flags.has("skip-backup") ? { skipBackup: true } : {}),
    };
    const job = await client.request<RouteRes<"POST /api/versions/upgrade">>(
      "POST",
      "/api/versions/upgrade",
      JSON.stringify(payload),
      { "Content-Type": "application/json" },
    );
    if (args.flags.has("json")) {
      console.log(JSON.stringify(job, null, 2));
      return job.status === "failed" ? 1 : 0;
    }
    pass(`Upgrade job ${job.id}: ${job.fromVersion} -> ${job.targetVersion} (${job.status})`);
    if (job.backupId) pass(`Pre-upgrade R2 backup: ${job.backupId}`);
    if (job.workflowRunUrl) pass(`Workflow: ${job.workflowRunUrl}`);
    if (job.message) (job.status === "failed" ? warn : pass)(job.message);
    if (job.manualCommand) console.log(`\nManual CLI command:\n  ${job.manualCommand}`);
    return job.status === "failed" ? 1 : 0;
  }

  const targetVersion = to ?? APP_VERSION;
  const tag = `v${targetVersion}`;
  const coreFilesPath = resolve("sektor.core-files.json");
  let corePaths: string[] = [
    "packages/core",
    "packages/cli",
    "apps/sektor/src/server",
    "apps/sektor/src/admin",
    "apps/sektor/src/styles/admin.css",
    "apps/sektor/src/db/schema.sql",
    "apps/sektor/src/components/sektor-blocks",
    "apps/sektor/src/sectors/server-registry.ts",
    "apps/sektor/src/sectors/admin-registry.ts",
    "registry/sectors.json",
  ];
  let siteOwnedPaths: string[] = [
    "apps/sektor/sektor.schema.json",
    "apps/sektor/sektor.seed.json",
    "apps/sektor/wrangler.jsonc",
    "apps/sektor/src/pages",
    "apps/sektor/src/layouts",
    "apps/sektor/src/styles/site.css",
    "apps/sektor/src/components/sections",
    "apps/sektor/src/components/landing",
    "apps/sektor/src/sectors/custom",
  ];
  if (existsSync(coreFilesPath)) {
    try {
      const parsed = JSON.parse(readFileSync(coreFilesPath, "utf8")) as { corePaths?: string[]; siteOwnedPaths?: string[] };
      if (Array.isArray(parsed.corePaths) && parsed.corePaths.length > 0) corePaths = parsed.corePaths;
      if (Array.isArray(parsed.siteOwnedPaths) && parsed.siteOwnedPaths.length > 0) siteOwnedPaths = parsed.siteOwnedPaths;
    } catch {
      warn(`Could not parse ${coreFilesPath}; using default core path list.`);
    }
  }

  pass(`Sektor path-scoped core upgrade plan -> ${tag}`);
  console.log(`\nPreserved site-owned paths (never overwritten):\n  ${siteOwnedPaths.join(", ")}`);
  console.log(`\nRun these in a bash terminal (Ubuntu/WSL, macOS or the VS Code terminal) at your site repository's root:`);
  console.log(`  1. Back up first (recommended):`);
  console.log(`     sektor backup --url <your-site> --token <your-token> --trigger pre-upgrade`);
  console.log(`  2. Fetch ${tag} from the Sektor source and apply core paths only:`);
  console.log(`     git remote add sektor-upstream https://github.com/16JoeTheCoder/Sektor.git   # once`);
  console.log(`     git fetch sektor-upstream --tags`);
  console.log(`     git checkout ${tag} -- sektor.core-files.json`);
  console.log(`     git checkout ${tag} -- ${corePaths.map((p) => p.replace(/\/\*\*$/, "")).join(" ")}`);
  console.log(`     (if ${tag}'s sektor.core-files.json lists new core paths, check those out too)`);
  console.log(`  3. Build, deploy and keep the change:`);
  console.log(`     corepack pnpm install`);
  console.log(`     corepack pnpm -r build`);
  console.log(`     corepack pnpm --filter @sektor/app exec wrangler deploy`);
  console.log(`     git add -A && git commit -m "chore: upgrade Sektor core to ${tag}" && git push`);
  return 0;
}
