/**
 * v2.2 MCP extensions that keep the five-tool ceiling: cms_read gains repo_tree, repo_file and stock targets;
 * cms_patch gains repo_commit, create_sector, add_section and stock_adjust modes. Repo access is scope-gated.
 */
import type { z } from "zod";
import type { mcpInputs } from "@sektor/core";
import { adjustStock, listStock, requireStock, stockHealth } from "../sectors/stock-manager/store";
import { ApiException, type Principal } from "./http";
import { cmsPatch } from "./patching";
import { assertRepoAccess, commitRepo, loadRepoTree, readRepoFile } from "./repo";
import { createCustomSector } from "./sectors";

export interface ExtendedReply { content: Record<string, unknown>; saved?: number; target?: string }
export const EXTENDED_PATCH_MODES: ReadonlySet<string> = new Set(["repo_commit", "create_sector", "add_section", "stock_adjust"]);

export async function extendedRead(env: Env, args: z.output<typeof mcpInputs.cms_read>, principal: Principal): Promise<ExtendedReply> {
  switch (args.target) {
    case "repo_tree": {
      assertRepoAccess(principal, "repo:read");
      const tree = await loadRepoTree(env, args.path ?? "");
      const files = args.path ? tree.entries.filter((entry) => entry.type === "blob").slice(0, args.limit ?? 40).map(({ path, size, class: cls }) => ({ path, size, class: cls })) : undefined;
      return { content: { ref: tree.ref, map: tree.compactMap, mapTokens: tree.mapTokens, truncated: tree.truncated, ...(files ? { files } : { hint: "Pass path to list files under a folder." }) } };
    }
    case "repo_file": {
      assertRepoAccess(principal, "repo:read");
      if (!args.path) throw new ApiException("BAD_REQUEST", '"path" is required for repo_file.');
      return { content: { ...(await readRepoFile(env, args.path, args.start, args.end)) } };
    }
    case "stock": {
      await requireStock(env);
      const [items, health] = await Promise.all([listStock(env, { q: args.slug, limit: args.limit ?? 50 }), stockHealth(env)]);
      return { content: { total: health.total, low: health.low, items: items.map(({ id, sku, name, qty, reserved, lowStockThreshold, location }) => ({ id, sku, name, qty, reserved, lowStockThreshold, location })) } };
    }
    default:
      throw new ApiException("BAD_REQUEST", `cms_read target "${args.target}" is not an extended target.`);
  }
}

export async function extendedPatch(env: Env, args: z.output<typeof mcpInputs.cms_patch>, principal: Principal): Promise<ExtendedReply> {
  switch (args.mode) {
    case "repo_commit": {
      assertRepoAccess(principal, "repo:write");
      if (!args.files?.length || !args.message) throw new ApiException("BAD_REQUEST", 'repo_commit needs "message" and at least one entry in "files".');
      const result = await commitRepo(env, { message: args.message, files: args.files, target: args.target ?? "branch", ...(args.slug ? { branch: args.slug } : {}), dryRun: args.dryRun ?? false }, principal.label);
      return { content: { ...result }, target: `repo:${result.branch}` };
    }
    case "create_sector": {
      if (!args.sector) throw new ApiException("BAD_REQUEST", 'create_sector needs a "sector" object: {slug, name, fields, seed?}.');
      if (args.dryRun) return { content: { dryRun: true, wouldCreate: args.sector.slug ?? null } };
      const created = await createCustomSector(env, args.sector, principal.label, new Set());
      return { content: { slug: created.slug, seeded: created.seeded, ms: created.ms, recordCount: created.state.recordCount }, target: `sector:${created.slug}` };
    }
    case "add_section": {
      if (!args.slug || !args.section) throw new ApiException("BAD_REQUEST", 'add_section needs "slug", "_rev" and a "section" {id, type, props}.');
      const path = `/sections/${args.index ?? "-"}`;
      const { result, saved, target } = await cmsPatch(env, { ...args, mode: "page", ops: [{ op: "add", path, value: args.section }] }, principal.label);
      return { content: { ...result }, saved, target };
    }
    case "stock_adjust": {
      await requireStock(env);
      if (!args.sku || args.delta === undefined) throw new ApiException("BAD_REQUEST", 'stock_adjust needs "sku" and a signed "delta".');
      if (args.dryRun) return { content: { dryRun: true, sku: args.sku, delta: args.delta } };
      const item = await adjustStock(env, { sku: args.sku, delta: args.delta }, "agent", args.reason ?? "Agent adjustment", principal.label);
      return { content: { sku: item.sku, qty: item.qty, reserved: item.reserved, low: item.qty - item.reserved <= item.lowStockThreshold }, target: `stock:${item.sku}` };
    }
    default:
      throw new ApiException("BAD_REQUEST", `Mode "${args.mode}" is not an extended mode.`);
  }
}
