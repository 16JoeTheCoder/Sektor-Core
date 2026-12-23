import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { exceedsMediaLimit, inspectSvg, MEDIA_LIMITS, parseImage, type RouteRes } from "@sektor/core";
import { CliError, createClient, fail, pass, warn, type Args } from "../cli";

const IMAGE = /\.(?:png|jpe?g|webp|gif|avif|svg)$/i;

function listImages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && IMAGE.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name)).sort();
}

/** Uploads images one at a time. Files the site already has are reported, not duplicated. */
export async function ingest(dir: string | undefined, args: Args): Promise<number> {
  if (!dir) throw new CliError("Use: sektor media ingest <dir> --url <site> --token <token>");
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new CliError(`${dir} is not a folder.`);
  const client = createClient(args);
  const files = listImages(dir);
  if (files.length === 0) {
    warn(`No images in ${dir}.`);
    return 0;
  }
  let failed = 0;
  const manifestEntries: {
    file: string; id: string; url: string; r2Key: string; mime: string; bytes: number; width: number; height: number; contentHash: string; deduped: boolean;
  }[] = [];
  for (const file of files) {
    const name = relative(dir, file);
    try {
      const bytes = new Uint8Array(readFileSync(file));
      if (exceedsMediaLimit(bytes.byteLength)) throw new CliError(`larger than ${MEDIA_LIMITS.maxBytes / 1024 ** 2} MB`);
      const info = parseImage(bytes);
      if (!info) throw new CliError("not a supported image");
      const problem = info.mime === "image/svg+xml" ? inspectSvg(bytes) : null;
      if (problem) throw new CliError(problem);
      const { asset, deduped } = await client.request<RouteRes<"POST /api/media">>("POST", "/api/media", bytes, {
        "Content-Type": info.mime, "X-Filename": encodeURIComponent(basename(file)),
      });
      manifestEntries.push({
        file: name.replaceAll("\\", "/"),
        id: asset.id,
        url: asset.url,
        r2Key: asset.r2Key,
        mime: asset.mime,
        bytes: asset.bytes,
        width: asset.width,
        height: asset.height,
        contentHash: asset.contentHash,
        deduped,
      });
      pass(`${name}  ${asset.width}x${asset.height}  ${asset.url}${deduped ? "  (already there)" : ""}`);
    } catch (error) {
      failed++;
      fail(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const manifestOut = args.flags.get("manifest-out");
  if (manifestOut) {
    const target = resolve(manifestOut);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(
      target,
      `${JSON.stringify({ generatedAt: new Date().toISOString(), origin: client.origin, assets: manifestEntries }, null, 2)}\n`,
    );
    pass(`Wrote media manifest to ${target} (${manifestEntries.length} assets).`);
  }
  console.log(`\n${files.length - failed} of ${files.length} images are in the library. Add descriptions in the admin before you use them.`);
  return failed ? 1 : 0;
}
