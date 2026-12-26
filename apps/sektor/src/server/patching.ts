/** cms_patch and causal rollback: apply ops, check the result, write it together with its inverse. */
import { z } from "zod";
import {
  applyPatch, blogInputSchema, diffFields, diffPage, diffPost, diffTheme, mcpInputs, propsSchema, revertPatch, sectionInstanceSchema, seoSchema, themeTokensSchema,
  type FieldChange, type JsonPatchOp, type PageContent, type PatchResult, type PolicyReport, type Props, type SnapshotRecord,
} from "@sektor/core";
import { checkPost, findPost, toInput, writePost } from "./blog";
import { openEntry, writeEntry } from "./branches";
import { bumpVersion, loadContext, now, parse, type PageRow, type SiteContext } from "./db";
import { ApiException, isGuardError, notFound, validate } from "./http";
import { checkRecord, deleteRecordStatements, findRecord, getCustomModule, writeRecord } from "./modules";
import { assertNewSlug, assertRev, assertStorable, deletePageStatements, draftOf, isInSync, preparePage, reportFor, rescorePages, savePage } from "./pages";
import { assertReadable, factsDoc, writeFacts, writeTheme, type FactsDoc } from "./settings";
import { snapshotStatement, toSnapshot, tokensSaved, type SnapshotRow } from "./snapshots";

const pageContentSchema = z.strictObject({ title: z.string().min(1).max(120), seo: seoSchema, sections: z.array(sectionInstanceSchema).max(64) });

export type PatchArgs = z.output<typeof mcpInputs.cms_patch>;
export interface PatchReply { result: PatchResult; saved: number; target: string }

const findPage = (env: Env, slug: string) => env.DB.prepare("SELECT * FROM sektor_pages WHERE slug = ?1").bind(slug).first<PageRow>();

/** A document that does not exist yet has revision 0 and starts as null, so creating it is an `add` at path "". */
function checkRev(current: number | undefined, sent: number, what: string): void {
  if (current === undefined && sent !== 0) throw notFound(what);
  assertRev(current ?? 0, sent);
}

export async function cmsPatch(env: Env, args: PatchArgs, author: string): Promise<PatchReply> {
  const ops = args.ops as JsonPatchOp[];
  if (args.mode !== "page" && args.mode !== "theme" && args.mode !== "post" && args.mode !== "record") {
    throw new ApiException("BAD_REQUEST", `Mode "${args.mode}" is handled by the extended patch router.`);
  }
  if (ops.length === 0) throw new ApiException("BAD_REQUEST", `"ops" needs at least one operation for mode "${args.mode}".`);
  const ctx = await loadContext(env);
  const label = args.label ?? "Agent edit";
  const dryRun = args.dryRun ?? false;
  const publish = args.publish ?? false;
  const slug = args.slug ?? "";
  if (args.mode !== "theme" && !slug) throw new ApiException("BAD_REQUEST", `"slug" is required for mode "${args.mode}".`);
  if (args.branch && args.mode !== "page") throw new ApiException("BAD_REQUEST", "Branches hold pages only.");
  const outcome = (rev: number, changes: FieldChange[], report: PolicyReport | null, scoreBefore: number, more: Partial<PatchResult> = {}): PatchResult => ({
    dryRun, committed: false, published: false, snapshotId: null, _rev: rev, changes, report, scoreDelta: report ? report.score - scoreBefore : 0, ...more,
  });

  switch (args.mode) {
    case "page": {
      if (args.branch) {
        const entry = await openEntry(env, args.branch, slug);
        assertRev(entry.base_rev, args._rev);
        const before = parse<PageContent>(entry.doc);
        const content = validate(pageContentSchema, applyPatch(before, ops).doc);
        assertStorable(ctx, slug, content);
        const changes = diffPage(before, content, ctx.manifest.sections);
        if (!dryRun && changes.length) await writeEntry(env, entry, content);
        return {
          result: outcome(entry.base_rev, changes, reportFor(ctx, content), reportFor(ctx, before).score, { committed: !dryRun && changes.length > 0 }),
          saved: dryRun ? 0 : tokensSaved(before, ops), target: `branch:${args.branch}/${slug}`,
        };
      }
      const row = await findPage(env, slug);
      checkRev(row?.rev, args._rev, `The page "${slug}"`);
      if (!row) {
        validate(z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/, "Use lowercase letters, digits and hyphens."), slug);
        assertNewSlug(slug);
      }
      const before = row ? draftOf(row) : null;
      const patched = applyPatch(before, ops);
      const content = validate(pageContentSchema, patched.doc);
      const change = { before: row, slug, content, publish, kind: "agent" as const, author };
      const { report } = preparePage(ctx, { ...change, publish: publish && !dryRun });
      const changes = diffPage(before ?? { title: "", seo: { title: "", description: "" }, sections: [] }, content, ctx.manifest.sections);
      const scoreBefore = before ? reportFor(ctx, before).score : 0;
      const target = `page:${slug}`;
      const rev = row?.rev ?? 0;
      const publishes = publish && !(row && isInSync(row));
      if (dryRun || (changes.length === 0 && !publishes)) return { result: outcome(rev, changes, report, scoreBefore), saved: 0, target };
      if (changes.length === 0) {
        const detail = await savePage(env, ctx, { ...change, kind: "publish" });
        return { result: outcome(detail._rev, changes, report, scoreBefore, { committed: true, published: true }), saved: 0, target };
      }
      const snapshot = snapshotStatement(env, {
        target, label, author, ops, reverseOps: patched.reverseOps, changes, revBefore: rev, revAfter: rev + 1,
        scoreBefore: before ? scoreBefore : null, scoreAfter: report.score, document: before ?? content,
      });
      const detail = await savePage(env, ctx, change, [snapshot.statement]);
      return { result: outcome(detail._rev, changes, report, scoreBefore, { committed: true, published: publish, snapshotId: snapshot.id }), saved: snapshot.saved, target };
    }

    case "theme": {
      assertRev(ctx.theme.rev, args._rev);
      const before = ctx.theme.tokens;
      const patched = applyPatch(before, ops);
      const tokens = validate(themeTokensSchema, patched.doc);
      assertReadable(tokens);
      const changes = diffTheme(before, tokens);
      if (dryRun || changes.length === 0) return { result: outcome(ctx.theme.rev, changes, null, 0), saved: 0, target: "theme" };
      const snapshot = snapshotStatement(env, {
        target: "theme", label, author, ops, reverseOps: patched.reverseOps, changes, revBefore: ctx.theme.rev, revAfter: ctx.theme.rev + 1, document: before,
      });
      const next = await writeTheme(env, ctx, tokens, [snapshot.statement]);
      await rescorePages(env, next);
      return { result: outcome(next.theme.rev, changes, null, 0, { committed: true, published: true, snapshotId: snapshot.id }), saved: snapshot.saved, target: "theme" };
    }

    case "post": {
      const row = await findPost(env, slug);
      checkRev(row?.rev, args._rev, `The post "${slug}"`);
      const before = row ? toInput(row) : null;
      const patched = applyPatch(before, ops);
      const input = validate(blogInputSchema, patched.doc);
      if (!row && input.slug !== slug) throw new ApiException("VALIDATION", `The new post's slug must be "${slug}".`);
      if (row && input.slug !== slug && (await findPost(env, input.slug))) throw new ApiException("CONFLICT", `A post already uses "/blog/${input.slug}".`);
      const status = publish ? "published" : (row?.status ?? "draft");
      const report = checkPost(input, dryRun ? "draft" : status);
      const changes = diffPost(before ?? {}, input);
      const scoreBefore = row?.seo_score ?? 0;
      const target = `blog:${input.slug}`;
      const rev = row?.rev ?? 0;
      if (dryRun || (changes.length === 0 && status === row?.status)) return { result: outcome(rev, changes, report, scoreBefore), saved: 0, target };
      const snapshot = changes.length ? snapshotStatement(env, {
        target, label, author, ops, reverseOps: patched.reverseOps, changes, revBefore: rev, revAfter: rev + 1,
        scoreBefore: row ? scoreBefore : null, scoreAfter: report.score, document: before ?? input,
      }) : null;
      const saved = await writePost(env, row, input, status, snapshot ? [snapshot.statement] : []);
      return { result: outcome(saved.rev, changes, report, scoreBefore, { committed: true, published: status === "published", snapshotId: snapshot?.id ?? null }), saved: snapshot?.saved ?? 0, target };
    }

    case "record": {
      const module = await getCustomModule(env, slug);
      const record = args.id ? await findRecord(env, slug, args.id) : null;
      if (args.id && !record) throw notFound("The record");
      checkRev(record?._rev, args._rev, "The record");
      const before = record?.data ?? null;
      const patched = applyPatch(before, ops);
      const data = checkRecord(module, validate(propsSchema, patched.doc));
      const changes = diffFields(module.fields, before ?? {}, data);
      const status = publish ? "published" : (record?.status ?? (args.publish === false ? "draft" : "published"));
      const rev = record?._rev ?? 0;
      if (dryRun || (changes.length === 0 && status === record?.status)) return { result: outcome(rev, changes, null, 0), saved: 0, target: `module:${slug}/${record?.id ?? "new"}` };
      const id = record?.id ?? `rec_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`;
      const target = `module:${slug}/${id}`;
      // Declared defaults may have been added to what the agent sent, so the stored op carries the final data.
      const exact: JsonPatchOp[] = record ? ops : [{ op: "add", path: "", value: data }];
      const reverseOps = record ? patched.reverseOps : applyPatch(null, exact, { limits: false }).reverseOps;
      const snapshot = changes.length ? snapshotStatement(env, { target, label, author, ops: exact, reverseOps, changes, revBefore: rev, revAfter: rev + 1, document: before ?? data }) : null;
      const saved = await writeRecord(env, module, record, { id, data, status }, snapshot ? [snapshot.statement] : []);
      return { result: outcome(saved._rev, changes, null, 0, { committed: true, published: status === "published", snapshotId: snapshot?.id ?? null }), saved: snapshot?.saved ?? 0, target };
    }
  }
}

const moved = () => new ApiException("CONFLICT", "Later edits changed the same content, so this change cannot be undone on its own. Edit the content directly instead.");

/** Validation problems during a rollback mean the content has moved on, which the caller should see as a conflict. */
async function asConflict<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isGuardError(error)) throw moved();
    if (error instanceof ApiException && ["VALIDATION", "POLICY_BLOCKED", "CONTRAST_BLOCKED", "REV_CONFLICT"].includes(error.code)) {
      throw new ApiException("CONFLICT", `Undoing this change would leave invalid content. ${error.message}`, error.details);
    }
    throw error;
  }
}

/** Undoes one snapshot on the current document. It removes exactly that change or returns CONFLICT. */
export async function rollbackSnapshot(env: Env, id: string, author: string): Promise<SnapshotRecord> {
  const row = await env.DB.prepare("SELECT * FROM sektor_snapshots WHERE id = ?1").bind(id).first<SnapshotRow>();
  if (!row) throw notFound("The snapshot");
  if (row.rolled_back_at) throw new ApiException("CONFLICT", "This change was already rolled back.");
  const snapshot = toSnapshot(row);
  const ctx = await loadContext(env);
  const at = now();
  const mark = [
    env.DB.prepare("INSERT INTO sektor_meta (key, value) SELECT 'guard', NULL WHERE NOT EXISTS (SELECT 1 FROM sektor_snapshots WHERE id = ?1 AND rolled_back_at IS NULL)").bind(id),
    env.DB.prepare("UPDATE sektor_snapshots SET rolled_back_at = ?2 WHERE id = ?1").bind(id, at),
  ];
  const revert = (current: unknown): unknown => {
    const reverted = revertPatch(current, snapshot.ops, snapshot.reverseOps);
    if (!reverted) throw moved();
    return reverted.doc;
  };
  const separator = snapshot.target.indexOf(":");
  const kind = separator === -1 ? snapshot.target : snapshot.target.slice(0, separator);
  const key = snapshot.target.slice(separator + 1);
  await asConflict(async () => {
    switch (kind) {
      case "page":
        return rollbackPage(env, ctx, key, revert, mark, author);
      case "theme": {
        await writeTheme(env, ctx, validate(themeTokensSchema, revert(ctx.theme.tokens)), mark);
        return;
      }
      case "facts": {
        await writeFacts(env, ctx, revert(factsDoc(ctx)) as FactsDoc, null, mark);
        return;
      }
      case "blog": {
        const post = await findPost(env, key);
        if (!post) throw new ApiException("CONFLICT", "That post no longer exists.");
        const doc = revert(toInput(post));
        if (doc === null) await env.DB.batch([...mark, env.DB.prepare("DELETE FROM sektor_blog_posts WHERE slug = ?1").bind(key), bumpVersion(env)]);
        else await writePost(env, post, validate(blogInputSchema, doc), post.status, mark);
        return;
      }
      case "module": {
        const [moduleSlug = "", recordId = ""] = key.split("/");
        const [module, record] = await Promise.all([getCustomModule(env, moduleSlug), findRecord(env, moduleSlug, recordId)]);
        if (!record) throw new ApiException("CONFLICT", "That record no longer exists.");
        const doc = revert(record.data);
        if (doc === null) await env.DB.batch([...mark, ...deleteRecordStatements(env, moduleSlug, recordId)]);
        else await writeRecord(env, module, record, { data: validate(propsSchema, doc) as Props, status: record.status }, mark);
        return;
      }
      default:
        throw new ApiException("CONFLICT", "This kind of change cannot be rolled back.");
    }
  });
  if (kind === "theme" || kind === "facts") await rescorePages(env, await loadContext(env));
  return { ...snapshot, rolledBackAt: at };
}

async function rollbackPage(env: Env, ctx: SiteContext, slug: string, revert: (current: unknown) => unknown, mark: Parameters<typeof savePage>[3], author: string): Promise<void> {
  const page = await findPage(env, slug);
  if (!page) throw new ApiException("CONFLICT", "That page no longer exists.");
  const doc = revert(draftOf(page));
  if (doc === null) {
    await env.DB.batch([...(mark ?? []), ...deletePageStatements(env, slug)]);
    return;
  }
  // If visitors currently see this draft, undoing it must reach them too.
  await savePage(env, ctx, { before: page, slug, content: validate(pageContentSchema, doc), publish: isInSync(page), kind: "restore", author }, mark);
}
