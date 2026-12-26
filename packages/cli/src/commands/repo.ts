import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { classifyRepoPath, compileRepoMap, guardRepoPath, type CoreFilesManifest, type RepoTreeEntry, type RouteRes } from "@sektor/core";
import { CliError, createClient, pass, type Args } from "../cli";

/** `sektor repo map`: the same compact map the Operator and MCP agents see, from git or from a site. */
export async function repo(subcommand: string | undefined, args: Args): Promise<number> {
  if (subcommand !== "map") throw new CliError("Use: sektor repo map [--dir <path>] [--json] | sektor repo map --url <site> --token <token>");
  if (args.flags.has("url") || process.env.SEKTOR_URL) {
    const tree = await createClient(args).request<RouteRes<"GET /api/repo/tree">>("GET", "/api/repo/tree");
    if (args.flags.has("json")) console.log(JSON.stringify(tree, null, 2));
    else console.log(tree.compactMap);
    pass(`${tree.entries.length} entries on ${tree.ref}, map ${tree.mapTokens} tokens${tree.cached ? " (cached)" : ""}.`);
    return 0;
  }
  const dir = resolve(args.flags.get("dir") ?? ".");
  let files: string[];
  try {
    files = execFileSync("git", ["ls-files"], { cwd: dir, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).split("\n").filter(Boolean);
  } catch {
    throw new CliError(`${dir} is not a git checkout.`);
  }
  let manifest: CoreFilesManifest = { corePaths: [], siteOwnedPaths: [] };
  try {
    manifest = JSON.parse(readFileSync(join(dir, "sektor.core-files.json"), "utf8")) as CoreFilesManifest;
  } catch {
    // No boundary file: everything counts as site-owned.
  }
  const entries: RepoTreeEntry[] = files.flatMap((path) => {
    const checked = guardRepoPath(path);
    if (!checked.ok) return [];
    let size = 0;
    try { size = statSync(join(dir, path)).size; } catch { /* deleted in the working tree */ }
    return [{ path: checked.path, type: "blob" as const, size, class: classifyRepoPath(checked.path, manifest) }];
  });
  const { map, tokens } = compileRepoMap(entries);
  if (args.flags.has("json")) console.log(JSON.stringify({ entries: entries.length, tokens, map }, null, 2));
  else console.log(map);
  pass(`${entries.length} files, map ${tokens} tokens (secrets, lockfiles and build output excluded).`);
  return 0;
}
