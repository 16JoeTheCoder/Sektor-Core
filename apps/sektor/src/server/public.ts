/** Public reads: the in-process loader for Astro pages, the public REST routes and the llms files. */
import type { Hono } from "hono";
import {
  BLOCK_TREE_SECTION, hydrateDefaults, pickLocale, resolveLocalizedProps, llmsFull, llmsIndex, pageToMarkdown, postToMarkdown, resolveSections, resolveSeo, resolveText,
  type AuthUser, type PageContent, type PublicLoader, type PublicPage, type PublicPost, type PublicSectorData, type PublicSite, type SectionInstance,
} from "@sektor/core";
import { sessionUser } from "./auth";
import { toPost } from "./blog";
import { ensureReady } from "./bootstrap";
import { branchPreview } from "./branches";
import { loadContext, type PageRow, type PostRow, type SiteContext } from "./db";
import { ApiException, notFound, reply, type AppContext, type AppEnv } from "./http";
import { draftOf, liveOf } from "./pages";
import { getI18nConfig } from "./preferences";
import { loadPublicSectorData } from "./sectors";
import { loadSeoConfig } from "./seo";

/** Fills missing fields, applies facts and drops sections whose type no longer exists. */
function present(ctx: SiteContext, slug: string, raw: PageContent, updatedAt: string, draft: boolean, locale: { code: string; base: string } | null): PublicPage {
  // Localized `$i18n` values collapse to one language before facts and bindings are resolved.
  // Always collapsed, so values written while i18n was on never render as raw objects after it is turned off.
  const content = resolveLocalizedProps(raw, locale?.code ?? "en", locale?.base ?? "en");
  const sections = content.sections.flatMap((section): SectionInstance[] => {
    const schema = ctx.manifest.sections.find((entry) => entry.type === section.type);
    if (!schema) return [];
    const props = hydrateDefaults(schema.fields, section.props);
    // A Tier B tree is free-form (sanitized at render), so hydration must not trim it to its declared root field.
    if (section.type === BLOCK_TREE_SECTION) props.tree = section.props.tree;
    return [{ ...section, props }];
  });
  return { slug, title: resolveText(content.title, ctx.factMap), seo: resolveSeo(content.seo, ctx.factMap), sections: resolveSections(sections, ctx.factMap), updatedAt, draft };
}

function toPublicPost(row: PostRow): PublicPost {
  const { _rev, seoScore, ...post } = toPost(row);
  return post;
}

interface Loader extends PublicLoader { context(): Promise<SiteContext> }

/** Every query runs at most once per loader. Create one loader per request. */
function createLoader(env: Env, request: Request): Loader {
  const memo = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const known = memo.get(key) as Promise<T> | undefined;
    if (known) return known;
    const started = ready().then(work);
    memo.set(key, started);
    return started;
  };
  let boot: Promise<void> | undefined;
  const ready = () => (boot ??= ensureReady(env));
  const context = () => once("context", () => loadContext(env));
  const user = () => once<AuthUser | null>("user", () => sessionUser(env, request));
  const pageRow = (slug: string) => once(`page ${slug}`, () => env.DB.prepare("SELECT * FROM sektor_pages WHERE slug = ?1").bind(slug).first<PageRow>());
  const url = new URL(request.url);
  const i18n = () => once("i18n", () => getI18nConfig(env));
  const locale = async () => {
    const config = await i18n();
    if (!config.enabled || config.locales.length < 2) return null;
    const cookie = /(?:^|;\s*)sektor_lang=([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)/.exec(request.headers.get("Cookie") ?? "")?.[1] ?? null;
    return { code: pickLocale(config, url.searchParams.get("lang"), cookie), base: config.defaultLocale };
  };

  return {
    context,
    canPreview: async () => (await user()) !== null,
    async site(): Promise<PublicSite> {
      const [ctx, config, picked, seo] = await Promise.all([context(), i18n(), locale(), once("seo", () => loadSeoConfig(env))]);
      return {
        seo, i18n: config, locale: picked?.code ?? config.defaultLocale,
        manifest: { site: ctx.manifest.site }, theme: ctx.theme.tokens, facts: ctx.factMap,
        pages: ctx.pages.filter((page) => page.status === "published").map(({ slug, title }) => ({ slug, title: resolveText(title, ctx.factMap) })),
      };
    },
    async page(slug, options) {
      const branch = url.searchParams.has("branch") ? await once(`branch ${slug}`, () => branchPreview(env, url, slug)) : null;
      const [ctx, picked] = await Promise.all([context(), locale()]);
      if (branch) return present(ctx, slug, branch.content, branch.updatedAt, true, picked);
      const row = await pageRow(slug);
      if (!row) return null;
      if (options?.draft && (await user())) return present(ctx, slug, draftOf(row), row.updated_at, true, picked);
      return row.status === "published" ? present(ctx, slug, liveOf(row), row.updated_at, false, picked) : null;
    },
    posts: () => once("posts", async () => {
      const { results } = await env.DB.prepare("SELECT * FROM sektor_blog_posts WHERE status = 'published' ORDER BY published_at DESC, slug LIMIT 200").all<PostRow>();
      return results.map(toPublicPost);
    }),
    async post(slug, options) {
      const row = await once(`post ${slug}`, () => env.DB.prepare("SELECT * FROM sektor_blog_posts WHERE slug = ?1").bind(slug).first<PostRow>());
      if (!row) return null;
      const visible = row.status === "published" || (options?.draft === true && (await user()) !== null);
      return visible ? toPublicPost(row) : null;
    },
    sector: (slug) => once<PublicSectorData>(`sector ${slug}`, () => loadPublicSectorData(env, slug)),
  };
}

/** Loads published records for an installed publicApi Sector directly in Astro SSR. */
export const loadPublicSector = (env: Env, slug: string): Promise<PublicSectorData> => loadPublicSectorData(env, slug);

export const createPublicLoader = (env: Env, request: Request): PublicLoader => createLoader(env, request);

const wantsMarkdown = (c: AppContext) => c.req.query("format") === "markdown" || (c.req.header("Accept") ?? "").toLowerCase().includes("text/markdown");

function markdown(c: AppContext, text: string, isPrivate = false): Response {
  return c.body(text, 200, {
    "Content-Type": "text/markdown; charset=utf-8", "X-Content-Type-Options": "nosniff", Vary: "Accept, Cookie",
    "Cache-Control": isPrivate ? "private, no-store" : "public, max-age=0, must-revalidate",
  });
}

async function wantsDraft(c: AppContext, loader: PublicLoader): Promise<boolean> {
  if (c.req.query("draft") !== "1") return false;
  if (!(await loader.canPreview())) throw new ApiException("UNAUTHORIZED", "Sign in to preview drafts.");
  return true;
}

export function registerPublic(app: Hono<AppEnv>): void {
  app.get("/api/public/site", async (c) => reply(c, "GET /api/public/site", await createLoader(c.env, c.req.raw).site()));

  app.get("/api/public/pages/:slug", async (c) => {
    const loader = createLoader(c.env, c.req.raw);
    const slug = c.req.param("slug");
    const page = await loader.page(slug, { draft: await wantsDraft(c, loader) });
    if (!page) throw notFound("The page");
    if (page.draft) c.header("X-Robots-Tag", "noindex, nofollow");
    if (wantsMarkdown(c)) return markdown(c, pageToMarkdown(page, (await loader.context()).manifest.sections, new URL(c.req.url).origin), page.draft);
    return reply(c, "GET /api/public/pages/:slug", page);
  });

  app.get("/api/public/blog", async (c) => reply(c, "GET /api/public/blog", await createLoader(c.env, c.req.raw).posts()));

  app.get("/api/public/blog/:slug", async (c) => {
    const loader = createLoader(c.env, c.req.raw);
    const draft = await wantsDraft(c, loader);
    const post = await loader.post(c.req.param("slug"), { draft });
    if (!post) throw notFound("The post");
    if (draft) c.header("X-Robots-Tag", "noindex, nofollow");
    return wantsMarkdown(c) ? markdown(c, postToMarkdown(post), draft) : reply(c, "GET /api/public/blog/:slug", post);
  });

  const text = { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=300" };

  app.get("/llms.txt", async (c) => {
    const ctx = await createLoader(c.env, c.req.raw).context();
    const resolve = (value: string) => resolveText(value, ctx.factMap);
    const pages = ctx.pages.filter((page) => page.status === "published").map((page) => ({ ...page, title: resolve(page.title), description: resolve(page.description) }));
    return c.body(llmsIndex({ ...ctx.manifest.site, origin: new URL(c.req.url).origin, pages, posts: ctx.posts }), 200, text);
  });

  app.get("/llms-full.txt", async (c) => {
    const loader = createLoader(c.env, c.req.raw);
    const [ctx, config] = await Promise.all([loader.context(), getI18nConfig(c.env)]);
    const base = { code: config.defaultLocale, base: config.defaultLocale };
    const { origin } = new URL(c.req.url);
    const [{ results }, posts] = await Promise.all([
      c.env.DB.prepare("SELECT * FROM sektor_pages WHERE status = 'published' ORDER BY sort_order, slug LIMIT 200").all<PageRow>(), loader.posts(),
    ]);
    const pages = results.filter((row) => !liveOf(row).seo.noindex).map((row) => pageToMarkdown(present(ctx, row.slug, liveOf(row), row.updated_at, false, base), ctx.manifest.sections, origin));
    return c.body(llmsFull(ctx.manifest.site, [...pages, ...posts.filter((post) => !post.seo.noindex).map(postToMarkdown)]), 200, text);
  });
}
