#!/usr/bin/env node
/** The `sektor` command. Exit code 0 means success, 1 means something needs attention. */
import { APP_VERSION } from "@sektor/core";
import { CliError, fail, HELP, parseArgs } from "./cli";
import { backup } from "./commands/backup";
import { doctor } from "./commands/doctor";
import { initModule } from "./commands/init-module";
import { ingest } from "./commands/media";
import { sector } from "./commands/sector";
import { sync } from "./commands/sync";
import { repo } from "./commands/repo";
import { stock } from "./commands/stock";
import { upgrade } from "./commands/upgrade";
import { validateManifest } from "./commands/validate";

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const [command, ...rest] = args.positional;
  if (args.flags.has("version")) {
    console.log(APP_VERSION);
    return 0;
  }
  if (!command || command === "help" || args.flags.has("help")) {
    console.log(HELP);
    return 0;
  }
  switch (command) {
    case "validate":
      return validateManifest(rest[0]);
    case "sync":
      return sync(args);
    case "media":
      if (rest[0] !== "ingest") throw new CliError("Use: sektor media ingest <dir> --url <site> --token <token> [--manifest-out <path>]");
      return ingest(rest[1], args);
    case "doctor":
      return doctor(args);
    case "sector":
      return sector(rest[0], rest[1], args);
    case "backup":
      return backup(args);
    case "upgrade":
      return upgrade(args);
    case "repo":
      return repo(rest[0], args);
    case "stock":
      return stock(rest[0], args);
    case "init-module":
      return initModule(rest[0], args);
    default:
      throw new CliError(`Unknown command "${command}".\n\n${HELP}`);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof CliError) fail(error.message);
    else fail(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
