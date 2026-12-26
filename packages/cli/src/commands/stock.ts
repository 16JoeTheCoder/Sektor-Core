import { writeFileSync } from "node:fs";
import { CliError, createClient, pass, type Args } from "../cli";

/** `sektor stock export`: the Stock Manager table as CSV, to a file or stdout. */
export async function stock(subcommand: string | undefined, args: Args): Promise<number> {
  if (subcommand !== "export") throw new CliError("Use: sektor stock export --url <site> --token <token> [--out <file.csv>]");
  const csv = await createClient(args).text("/api/sectors/stock-manager/export.csv");
  const out = args.flags.get("out");
  const rows = Math.max(0, csv.trim().split("\n").length - 1);
  if (out) {
    writeFileSync(out, csv);
    pass(`Wrote ${rows} stock rows to ${out}.`);
  } else process.stdout.write(csv);
  return 0;
}
