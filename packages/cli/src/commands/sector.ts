import { slugSchema, type RouteRes } from "@sektor/core";
import { CliError, createClient, pass, warn, type Args } from "../cli";

export async function sector(subcommand: string | undefined, slug: string | undefined, args: Args): Promise<number> {
  if (!subcommand || !["list", "install", "uninstall"].includes(subcommand)) {
    throw new CliError("Use: sektor sector list | install <slug> | uninstall <slug> [--purge] --url <site> --token <token>");
  }

  const client = createClient(args);

  if (subcommand === "list") {
    const registry = await client.request<RouteRes<"GET /api/sectors/registry">>("GET", "/api/sectors/registry");
    if (args.flags.has("json")) {
      console.log(JSON.stringify(registry, null, 2));
      return 0;
    }
    console.log(`Sektor v${registry.appVersion} Sector Registry (${registry.source})\n`);
    for (const item of registry.sectors) {
      const status = item.installed
        ? item.installedState?.enabled
          ? `installed (${item.installedState.recordCount} records)`
          : "installed (disabled)"
        : "available";
      const tier = item.tier === "code" ? (item.codeAvailable ? "code" : "code:unavailable") : "runtime";
      const line = `${item.slug.padEnd(20)} [${tier.padEnd(7)}] v${item.version}  ${status}`;
      if (item.compatible) pass(line);
      else warn(`${line}  (incompatible: ${item.sektorCompat})`);
    }
    return 0;
  }

  if (!slug || !slugSchema.safeParse(slug).success) {
    throw new CliError(`Use: sektor sector ${subcommand} <slug> --url <site> --token <token>`);
  }

  if (subcommand === "install") {
    const installed = await client.request<RouteRes<"POST /api/sectors/install/:slug">>(
      "POST",
      `/api/sectors/install/${encodeURIComponent(slug)}`,
      "{}",
      { "Content-Type": "application/json" },
    );
    pass(`Installed "${installed.manifest.name}" (${installed.slug} v${installed.version}, ${installed.tier}).`);
    if (installed.manifest.publicApi) {
      pass(`Public feed: ${client.origin}/api/public/sectors/${installed.slug}`);
    }
    pass(`Admin view: ${client.origin}/admin/m/${installed.slug}`);
    return 0;
  }

  const purge = args.flags.has("purge");
  const query = purge ? "?purge=1" : "";
  const removed = await client.request<RouteRes<"DELETE /api/sectors/install/:slug">>(
    "DELETE",
    `/api/sectors/install/${encodeURIComponent(slug)}${query}`,
  );
  pass(removed.purged ? `Purged sector "${removed.slug}" and its records.` : `Archived sector "${removed.slug}" (records preserved).`);
  return 0;
}
