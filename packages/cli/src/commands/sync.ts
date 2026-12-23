import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadManifest, type RouteRes } from "@sektor/core";
import { CliError, createClient, findSchema, pass, printIssues, readSchema, warn, type Args } from "../cli";

export async function sync(args: Args): Promise<number> {
  if (args.flags.has("push") && args.flags.has("pull")) throw new CliError("Choose --push or --pull, not both.");
  const client = createClient(args);
  const file = args.flags.get("file");

  if (args.flags.has("pull")) {
    const remote = await client.request<RouteRes<"GET /api/schemas">>("GET", "/api/schemas");
    const loaded = loadManifest(remote);
    if (!loaded.ok) {
      printIssues(loaded.issues);
      throw new CliError("The site sent a schema this version cannot read.");
    }
    const target = file ? resolve(file) : existsSync("./sektor.schema.json") || !existsSync("./apps/sektor/sektor.schema.json") ? resolve("./sektor.schema.json") : findSchema();
    writeFileSync(target, `${JSON.stringify(loaded.manifest, null, 2)}\n`);
    pass(`Saved ${target}.`);
    return 0;
  }

  const path = findSchema(file);
  const result = await client.request<RouteRes<"POST /api/schemas/sync">>("POST", "/api/schemas/sync", JSON.stringify(readSchema(path)), { "Content-Type": "application/json" });
  for (const name of result.added) pass(`added ${name}`);
  for (const name of result.changed) pass(`updated ${name}`);
  for (const name of result.removed) warn(`${name} is no longer declared. Pages that use it keep their content but cannot be published.`);
  if (result.added.length + result.changed.length + result.removed.length === 0) pass("Nothing to change.");
  pass(`${client.origin} uses ${path}.`);
  return 0;
}
