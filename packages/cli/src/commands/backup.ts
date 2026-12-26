import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { backupTriggerSchema, type RouteRes } from "@sektor/core";
import { CliError, createClient, noRedirect, pass, type Args } from "../cli";

export async function backup(args: Args): Promise<number> {
  const client = createClient(args);
  const rawTrigger = args.flags.get("trigger") ?? "manual";
  const parsedTrigger = backupTriggerSchema.safeParse(rawTrigger);
  if (!parsedTrigger.success) {
    throw new CliError(`Invalid --trigger "${rawTrigger}". Use manual, pre-upgrade, pre-revert, or scheduled.`);
  }

  const record = await client.request<RouteRes<"POST /api/versions/backups">>(
    "POST",
    "/api/versions/backups",
    JSON.stringify({ trigger: parsedTrigger.data }),
    { "Content-Type": "application/json" },
  );

  if (args.flags.has("json")) {
    console.log(JSON.stringify(record, null, 2));
  } else {
    const totalRows = Object.values(record.tableCounts).reduce((sum, count) => sum + count, 0);
    pass(`Created backup ${record.id} (${record.bytes} bytes, ${totalRows} rows across ${Object.keys(record.tableCounts).length} tables).`);
    pass(`R2 key: ${record.r2Key}`);
    pass(`SHA-256: ${record.sha256}`);
  }

  const outPath = args.flags.get("out");
  if (outPath) {
    const token = args.flags.get("token") ?? process.env.SEKTOR_TOKEN ?? "";
    const response = await fetch(`${client.origin}/api/versions/backups/${encodeURIComponent(record.id)}/download`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: "manual",
    }).then(noRedirect);
    if (!response.ok) {
      throw new CliError(`Backup created (${record.id}), but download failed with HTTP ${response.status}.`);
    }
    const text = await response.text();
    const target = resolve(outPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, `${text}\n`);
    pass(`Downloaded backup bundle to ${target}.`);
  }

  return 0;
}
