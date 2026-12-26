/** Branches: page copies with three-way merge and signed preview links. */
import {
  diffPage, mergeThreeWay,
  type BranchRecord, type MergeConflict, type MergeStrategy, type PageContent,
} from "@sektor/core";
import { bumpVersion, loadContext, now, pagePath, parse, rows, type PageRow } from "./db";
import { ApiException, notFound } from "./http";
import { commitPages, draftOf, preparePage } from "./pages";
import { base64Url, constantTimeEqual } from "./random";

const LINK_SECONDS = 7 * 86_400;

interface BranchRow { slug: string; label: string; status: BranchRecord["status"]; created_at: string; updated_at: string }
export interface EntryRow { branch_slug: string; page_slug: string; base_rev: number; base_doc: string; doc: string; updated_at: string }

async function previewSecret(env: Env): Promise<string> {
  const row = await env.DB.prepare("SELECT value FROM sektor_meta WHERE key = 'preview_secret'").first<{ value: string }>();
  if (!row) throw new ApiException("INTERNAL", "The preview key is missing.");
  return row.value;
}

async function sign(secret: string, branch: string, page: string, expires: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return base64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${branch}\n${page}\n${expires}`))));
}

/** The branch copy of a page when the URL carries a valid, unexpired signature for exactly that page. */
export async function branchPreview(env: Env, url: URL, page: string): Promise<{ content: PageContent; updatedAt: string } | null> {
  const branch = url.searchParams.get("branch");
  const signature = url.searchParams.get("sig") ?? "";
  const expires = Number(url.searchParams.get("exp"));
  if (!branch || !signature || !Number.isInteger(expires) || expires * 1000 < Date.now()) return null;
  const encode = (text: string) => new TextEncoder().encode(text);
  if (!constantTimeEqual(encode(await sign(await previewSecret(env), branch, page, expires)), encode(signature))) return null;
  const row = await env.DB.prepare(`SELECT e.doc, e.updated_at FROM sektor_branch_entries e JOIN sektor_branches b ON b.slug = e.branch_slug
    WHERE e.branch_slug = ?1 AND e.page_slug = ?2 AND b.status = 'open'`).bind(branch, page).first<{ doc: string; updated_at: string }>();
  return row ? { content: parse(row.doc), updatedAt: row.updated_at } : null;
}

export async function listBranches(env: Env, only?: string): Promise<BranchRecord[]> {
  const [branches, entries, pages] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM sektor_branches WHERE ?1 IS NULL OR slug = ?1 ORDER BY status DESC, updated_at DESC LIMIT 50").bind(only ?? null),
    env.DB.prepare("SELECT * FROM sektor_branch_entries WHERE ?1 IS NULL OR branch_slug = ?1 ORDER BY page_slug").bind(only ?? null),
    env.DB.prepare("SELECT * FROM sektor_pages WHERE slug IN (SELECT page_slug FROM sektor_branch_entries)"),
  ]);
  const branchRows = rows<BranchRow>(branches);
  if (branchRows.length === 0) return [];
  const [ctx, secret] = await Promise.all([loadContext(env), previewSecret(env)]);
  const drafts = new Map(rows<PageRow>(pages).map((row) => [row.slug, draftOf(row)]));
  const expires = Math.floor(Date.now() / 1000) + LINK_SECONDS;
  return Promise.all(branchRows.map(async (branch): Promise<BranchRecord> => {
    const own = rows<EntryRow>(entries).filter((entry) => entry.branch_slug === branch.slug);
    return {
      slug: branch.slug, label: branch.label, status: branch.status, createdAt: branch.created_at, updatedAt: branch.updated_at,
      entries: own.map((entry) => {
        const base = parse<PageContent>(entry.base_doc);
        const doc = parse<PageContent>(entry.doc);
        const draft = drafts.get(entry.page_slug);
        return {
          pageSlug: entry.page_slug, baseRev: entry.base_rev, changes: diffPage(base, doc, ctx.manifest.sections),
          conflicts: draft && branch.status === "open" ? mergeThreeWay(base, draft, doc).conflicts : [],
        };
      }),
      previewUrls: branch.status === "open" ? await Promise.all(own.map(async (entry) => {
        const query = new URLSearchParams({ branch: branch.slug, exp: String(expires), sig: await sign(secret, branch.slug, entry.page_slug, expires) });
        return `${pagePath(entry.page_slug)}?${query}`;
      })) : [],
    };
  }));
}

export async function getBranch(env: Env, slug: string): Promise<BranchRecord> {
  const [branch] = await listBranches(env, slug);
  if (!branch) throw notFound(`The branch "${slug}"`);
  return branch;
}

export async function createBranch(env: Env, input: { slug: string; label: string; pages: string[] }): Promise<BranchRecord> {
  const wanted = [...new Set(input.pages)];
  const result = await env.DB.prepare("SELECT * FROM sektor_pages WHERE slug IN (SELECT value FROM json_each(?1))").bind(JSON.stringify(wanted)).all();
  const pages = rows<PageRow>(result);
  const missing = wanted.find((slug) => !pages.some((page) => page.slug === slug));
  if (missing) throw notFound(`The page "${missing}"`);
  const at = now();
  const entries = pages.map((page) => ({ slug: page.slug, rev: page.rev, doc: JSON.stringify(draftOf(page)) }));
  const [created] = await env.DB.batch([
    env.DB.prepare("INSERT INTO sektor_branches (slug, label, status, created_at, updated_at) VALUES (?1, ?2, 'open', ?3, ?3) ON CONFLICT DO NOTHING").bind(input.slug, input.label, at),
    // created_at matches only for the branch made by this call, so a clash cannot add pages to an existing branch.
    env.DB.prepare(`INSERT INTO sektor_branch_entries (branch_slug, page_slug, base_rev, base_doc, doc, updated_at)
      SELECT ?2, value->>'slug', value->>'rev', value->>'doc', value->>'doc', ?3 FROM json_each(?1)
      WHERE EXISTS (SELECT 1 FROM sektor_branches WHERE slug = ?2 AND created_at = ?3) ON CONFLICT DO NOTHING`).bind(JSON.stringify(entries), input.slug, at),
    bumpVersion(env),
  ]);
  if (!created?.meta.changes) throw new ApiException("CONFLICT", `A branch called "${input.slug}" already exists.`);
  return getBranch(env, input.slug);
}

export async function openEntry(env: Env, branch: string, page: string): Promise<EntryRow> {
  const row = await env.DB.prepare(`SELECT e.* FROM sektor_branch_entries e JOIN sektor_branches b ON b.slug = e.branch_slug
    WHERE e.branch_slug = ?1 AND e.page_slug = ?2 AND b.status = 'open'`).bind(branch, page).first<EntryRow>();
  if (!row) throw notFound(`An open branch "${branch}" with the page "${page}"`);
  return row;
}

/** Opens the page's entry on an open branch, adding it from the current draft the first time a branch touches it. */
export async function ensureEntry(env: Env, branch: string, page: string): Promise<EntryRow> {
  const existing = await env.DB.prepare(`SELECT e.* FROM sektor_branch_entries e JOIN sektor_branches b ON b.slug = e.branch_slug
    WHERE e.branch_slug = ?1 AND e.page_slug = ?2 AND b.status = 'open'`).bind(branch, page).first<EntryRow>();
  if (existing) return existing;
  const row = await env.DB.prepare("SELECT * FROM sektor_pages WHERE slug = ?1").bind(page).first<PageRow>();
  if (!row) throw notFound(`The page "${page}"`);
  const doc = JSON.stringify(draftOf(row));
  await env.DB.prepare(`INSERT INTO sektor_branch_entries (branch_slug, page_slug, base_rev, base_doc, doc, updated_at)
    SELECT ?1, ?2, ?3, ?4, ?4, ?5 WHERE EXISTS (SELECT 1 FROM sektor_branches WHERE slug = ?1 AND status = 'open') ON CONFLICT DO NOTHING`)
    .bind(branch, page, row.rev, doc, now()).run();
  return openEntry(env, branch, page);
}

export async function writeEntry(env: Env, entry: EntryRow, content: PageContent): Promise<void> {
  const at = now();
  const result = await env.DB.prepare("UPDATE sektor_branch_entries SET doc = ?1, updated_at = ?2 WHERE branch_slug = ?3 AND page_slug = ?4 AND doc = ?5")
    .bind(JSON.stringify(content), at, entry.branch_slug, entry.page_slug, entry.doc).run();
  if (!result.meta.changes) throw new ApiException("REV_CONFLICT", "Someone else changed this branch first. Read it and try again.");
  await env.DB.prepare("UPDATE sektor_branches SET updated_at = ?1 WHERE slug = ?2").bind(at, entry.branch_slug).run();
}

/** Merges every page of a branch into the drafts in one transaction, or changes nothing. */
export async function mergeBranch(env: Env, slug: string, strategy: MergeStrategy | undefined, author: string): Promise<string[]> {
  const [branch, entryResult, pageResult] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM sektor_branches WHERE slug = ?1").bind(slug),
    env.DB.prepare("SELECT * FROM sektor_branch_entries WHERE branch_slug = ?1 ORDER BY page_slug").bind(slug),
    env.DB.prepare("SELECT * FROM sektor_pages WHERE slug IN (SELECT page_slug FROM sektor_branch_entries WHERE branch_slug = ?1)").bind(slug),
  ]);
  const row = rows<BranchRow>(branch)[0];
  if (!row) throw notFound(`The branch "${slug}"`);
  if (row.status === "merged") throw new ApiException("CONFLICT", "This branch is already merged.");
  const ctx = await loadContext(env);
  const pages = new Map(rows<PageRow>(pageResult).map((page) => [page.slug, page]));
  const conflicts: MergeConflict[] = [];
  const clashing = new Set<string>();
  const merges = rows<EntryRow>(entryResult).map((entry) => {
    const before = pages.get(entry.page_slug);
    if (!before) throw new ApiException("CONFLICT", `The page "${entry.page_slug}" no longer exists.`);
    const outcome = mergeThreeWay<PageContent>(parse(entry.base_doc), draftOf(before), parse(entry.doc), strategy ?? "ours");
    if (outcome.conflicts.length) clashing.add(entry.page_slug);
    conflicts.push(...outcome.conflicts);
    return { before, content: outcome.merged, changed: outcome.ops.length > 0 };
  });
  if (conflicts.length && !strategy) {
    throw new ApiException("MERGE_CONFLICT", `Both sides changed the same content on: ${[...clashing].join(", ")}. Choose which side to keep.`, conflicts);
  }
  const writes = merges.filter((merge) => merge.changed)
    .map(({ before, content }) => preparePage(ctx, { before, slug: before.slug, content, publish: false, kind: "merge", author }));
  await commitPages(env, ctx, writes, [
    env.DB.prepare("INSERT INTO sektor_meta (key, value) SELECT 'guard', NULL WHERE NOT EXISTS (SELECT 1 FROM sektor_branches WHERE slug = ?1 AND status = 'open')").bind(slug),
    env.DB.prepare("UPDATE sektor_branches SET status = 'merged', updated_at = ?2 WHERE slug = ?1").bind(slug, now()),
  ]);
  return writes.map((write) => write.slug);
}

export async function discardBranch(env: Env, slug: string): Promise<void> {
  const [, removed] = await env.DB.batch([
    env.DB.prepare("DELETE FROM sektor_branch_entries WHERE branch_slug = ?1").bind(slug),
    env.DB.prepare("DELETE FROM sektor_branches WHERE slug = ?1").bind(slug),
    bumpVersion(env),
  ]);
  if (!removed?.meta.changes) throw notFound(`The branch "${slug}"`);
}
