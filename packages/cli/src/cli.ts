/** Argument parsing, output and the API client shared by every command. */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadManifest, type ApiResponse, type SiteSchemaManifest, type ValidationIssue } from "@sektor/core";

export const HELP = `sektor: command line for a Sektor site

  sektor validate [path]                        Check a sektor.schema.json file
  sektor sync --url <site> --token <token>      Send the local schema to a site (--push, the default)
  sektor sync --url <site> --token <token> --pull [--file <path>]
                                                Save the site's schema to the local file
  sektor media ingest <dir> --url <site> --token <token> [--manifest-out <path>]
                                                Upload every image in a folder
  sektor doctor --url <site>                    Check that a site is healthy
  sektor sector list --url <site> --token <token>
                                                List available and installed Sectors
  sektor sector install <slug> --url <site> --token <token>
                                                Install a Sector from the registry
  sektor sector uninstall <slug> [--purge] --url <site> --token <token>
                                                Archive (or --purge) an installed Sector
  sektor backup --url <site> --token <token> [--out <path>]
                                                Create an R2 D1 backup (and optionally download it)
  sektor upgrade [--to <ver>] [--url <site> --token <token>] [--skip-backup]
                                                Trigger a core upgrade or print safe local steps
  sektor init-module <slug> [--url --token]     Write a starter module, or create it on a site
  sektor repo map [--dir <path>] [--json]       Compact repo map (< 600 tokens) from the local checkout
  sektor repo map --url <site> --token <token>  The site's repo map through the guarded repo API (repo:read)
  sektor stock export --url <site> --token <token> [--out <file.csv>]
                                                Download the Stock Manager table as CSV

The token needs the admin:write scope. SEKTOR_URL and SEKTOR_TOKEN work in place of the flags.`;

export class CliError extends Error {}

/** fetch() with `redirect: "manual"`: a 3xx is refused so a token never follows a redirect to another host. */
export function noRedirect(response: Response): Response {
  if (response.status >= 300 && response.status < 400) throw new CliError(`The site answered ${response.status} (redirect to ${response.headers.get("location") ?? "?"}). Use the final https URL.`);
  return response;
}

export interface Args { positional: string[]; flags: Map<string, string> }

const SWITCHES = new Set(["push", "pull", "help", "version", "force", "purge", "skip-backup", "json"]);
const VALUE_FLAGS = new Set(["url", "token", "file", "manifest-out", "to", "trigger", "out", "dir"]);

export function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [name = "", inline] = arg.slice(2).split(/=(.*)/s);
    if (SWITCHES.has(name)) flags.set(name, "true");
    else if (!VALUE_FLAGS.has(name)) throw new CliError(`Unknown option --${name}.`);
    else {
      const value = inline ?? argv[++i];
      if (!value || value.startsWith("--")) throw new CliError(`--${name} needs a value.`);
      flags.set(name, value);
    }
  }
  return { positional, flags };
}

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: number, text: string) => (color ? `\u001b[${code}m${text}\u001b[0m` : text);
export const pass = (text: string) => console.log(`${paint(32, "ok")}    ${text}`);
export const warn = (text: string) => console.log(`${paint(33, "warn")}  ${text}`);
export const fail = (text: string) => console.error(`${paint(31, "error")} ${text}`);

export function printIssues(issues: ValidationIssue[]): void {
  for (const issue of issues) fail(`${issue.path || "/"}  ${issue.message}`);
}

/* ---------------------------- schema file ---------------------------- */

const DEFAULT_PATHS = ["./sektor.schema.json", "./apps/sektor/sektor.schema.json"];

export function findSchema(path?: string): string {
  const found = (path ? [path] : DEFAULT_PATHS).map((entry) => resolve(entry)).find((entry) => existsSync(entry));
  if (!found) throw new CliError(path ? `No file at ${path}.` : `No schema found. Looked in ${DEFAULT_PATHS.join(" and ")}.`);
  return found;
}

/** Reads and fully checks a schema file. Prints every problem before giving up. */
export function readSchema(path: string): SiteSchemaManifest {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new CliError(`${path} could not be read as JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const loaded = loadManifest(json);
  if (!loaded.ok) {
    printIssues(loaded.issues);
    throw new CliError(`${path} has ${loaded.issues.length} ${loaded.issues.length === 1 ? "problem" : "problems"}.`);
  }
  return loaded.manifest;
}

/* ---------------------------- API client ---------------------------- */

export function siteUrl(args: Args): string {
  const raw = args.flags.get("url") ?? process.env.SEKTOR_URL;
  if (!raw) throw new CliError("Add --url, for example --url https://example.com.");
  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    throw new CliError(`"${raw}" is not a web address.`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new CliError("--url must start with https:// or http://.");
  return url.origin;
}

export interface Client {
  origin: string;
  request<T>(method: string, path: string, body?: RequestInit["body"], headers?: Record<string, string>): Promise<T>;
  /** Non-JSON responses (CSV exports). Throws on non-2xx. */
  text(path: string): Promise<string>;
}

export function createClient(args: Args): Client {
  const origin = siteUrl(args);
  const token = args.flags.get("token") ?? process.env.SEKTOR_TOKEN;
  if (!token) throw new CliError("Add --token, or set SEKTOR_TOKEN. Create one in the admin under Settings.");
  const { protocol, hostname } = new URL(origin);
  if (protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(hostname)) throw new CliError("Refusing to send a token over plain http. Use https.");
  return {
    origin,
    async request<T>(method: string, path: string, body?: RequestInit["body"], headers: Record<string, string> = {}): Promise<T> {
      const response = await fetch(origin + path, { method, body, headers: { Authorization: `Bearer ${token}`, ...headers }, redirect: "manual" }).then(noRedirect).catch((error: unknown) => {
        throw new CliError(`Could not reach ${origin}: ${error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error)}`);
      });
      const reply = (await response.json().catch(() => null)) as ApiResponse<T> | null;
      if (!reply) throw new CliError(`${origin}${path} answered ${response.status} without JSON. Is this a Sektor site?`);
      if (!reply.ok) throw new CliError(`${reply.error.code}: ${reply.error.message}`);
      return reply.data;
    },
    async text(path: string): Promise<string> {
      const response = await fetch(origin + path, { headers: { Authorization: `Bearer ${token}` }, redirect: "manual" }).then(noRedirect).catch((error: unknown) => {
        throw new CliError(`Could not reach ${origin}: ${error instanceof Error ? error.message : String(error)}`);
      });
      const body = await response.text();
      if (!response.ok) throw new CliError(`${origin}${path} answered ${response.status}: ${body.slice(0, 200)}`);
      return body;
    },
  };
}
