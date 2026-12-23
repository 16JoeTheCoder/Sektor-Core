import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { BUILT_IN_MODULES, slugSchema, type FieldDef, type ModuleCreate, type RouteRes } from "@sektor/core";
import { CliError, createClient, pass, type Args } from "../cli";

/** Creates a starter module on a site when a URL is given, otherwise writes it to modules/<slug>.json. */
export async function initModule(slug: string | undefined, args: Args): Promise<number> {
  if (!slug || !slugSchema.safeParse(slug).success) throw new CliError("Use: sektor init-module <slug>, with lowercase letters, digits and hyphens.");
  if ((BUILT_IN_MODULES as readonly string[]).includes(slug)) throw new CliError(`"${slug}" is a built-in module. Choose another name.`);
  const label = slug.split("-").map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(" ").slice(0, 60);
  const fields: FieldDef[] = [
    { key: "name", label: "Name", type: "text", required: true, max: 120 },
    { key: "summary", label: "Summary", type: "textarea", max: 280 },
    { key: "image", label: "Image", type: "media" },
    { key: "link", label: "Link", type: "url" },
    { key: "featured", label: "Featured", type: "boolean", default: false },
  ];
  const module: ModuleCreate = { slug, label, icon: "Box", fields, config: {} };
  const body = JSON.stringify(module, null, 2);

  if (args.flags.has("url") || process.env.SEKTOR_URL) {
    const client = createClient(args);
    const created = await client.request<RouteRes<"POST /api/modules">>("POST", "/api/modules", body, { "Content-Type": "application/json" });
    pass(`Created "${created.label}" with ${created.fields.length} fields. Open ${client.origin}/admin/m/${created.slug}.`);
    return 0;
  }
  const file = resolve(args.flags.get("file") ?? `modules/${slug}.json`);
  if (existsSync(file) && !args.flags.has("force")) throw new CliError(`${file} already exists. Add --force to replace it.`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${body}\n`);
  pass(`Wrote ${file}.`);
  console.log("Edit its fields, then POST it to /api/modules, or run this command again with --url and --token to create it on a site.");
  return 0;
}
