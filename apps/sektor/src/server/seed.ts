/** Builds every seed row in memory. Sample telemetry and sample snapshots are always flagged `sample = 1`. */
import {
  applyPatch, BUILT_IN_MODULES, collectFactRefs, countWords, DEFAULT_SENTINEL, DEFAULT_THEME, diffPage, diffPost, diffTheme,
  estimateTokens, evaluatePage, evaluatePost, getPointer, MCP_TOOLS,
  type BlogInput, type FieldChange, type JsonPatchOp, type ModuleGroup, type SiteSchemaManifest,
} from "@sektor/core";
import { base64Url, randomBytes } from "./random";

/** Optional site-owned seed content in apps/sektor/sektor.seed.json. Core never ships site copy. */
export interface SeedPost {
  slug: string;
  title: string;
  excerpt: string;
  body: string;
  tags: string[];
  seo: BlogInput["seo"];
  daysAgo: number;
}
export interface SeedEdit { target: string; path: string; before: string; label: string; daysAgo: number }
export interface SeedConfig {
  schemaVersion?: number;
  author?: string;
  telemetryPaths?: { path: string; base: number }[];
  sampleEdits?: SeedEdit[];
  posts?: SeedPost[];
}

const FALLBACK_SEED: Required<Omit<SeedConfig, "schemaVersion">> = {
  author: "Site Owner",
  telemetryPaths: [{ path: "/", base: 70 }],
  sampleEdits: [],
  posts: [],
};

function loadSeedConfig(): Required<Omit<SeedConfig, "schemaVersion">> {
  const modules = import.meta.glob("../../sektor.seed.json", { eager: true, import: "default" }) as Record<string, unknown>;
  const raw = Object.values(modules)[0];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return FALLBACK_SEED;
  const value = raw as SeedConfig;
  return {
    author: typeof value.author === "string" && value.author.trim() ? value.author.trim() : FALLBACK_SEED.author,
    telemetryPaths: Array.isArray(value.telemetryPaths) && value.telemetryPaths.length > 0 ? value.telemetryPaths : FALLBACK_SEED.telemetryPaths,
    sampleEdits: Array.isArray(value.sampleEdits) ? value.sampleEdits : FALLBACK_SEED.sampleEdits,
    posts: Array.isArray(value.posts) ? value.posts : FALLBACK_SEED.posts,
  };
}

export const SEED = loadSeedConfig();

const DAY = 86_400_000;
export const SAMPLE_PREFIX = "sample:";

const MODULES: Record<(typeof BUILT_IN_MODULES)[number], { label: string; icon: string; group: ModuleGroup }> = {
  dashboard: { label: "Dashboard", icon: "LayoutDashboard", group: "workspace" },
  pages: { label: "Pages", icon: "PanelsTopLeft", group: "content" },
  media: { label: "Media", icon: "Image", group: "content" },
  blog: { label: "Blog", icon: "Newspaper", group: "content" },
  settings: { label: "Settings", icon: "Settings", group: "system" },
  agents: { label: "Agent", icon: "Sparkles", group: "system" },
};

/** Small deterministic generator, so the sample series looks the same on every new site. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function telemetry(today: number) {
  const random = sequence(20_26);
  const paths = SEED.telemetryPaths;
  const tools: Record<(typeof MCP_TOOLS)[number], number> = { site_brief: 5, cms_read: 11, cms_patch: 6, cms_verify: 5, cms_memory: 2 };
  const rows: { day: string; kind: string; key: string; count: number; samples: number[]; tokens: number }[] = [];
  for (let ago = 13; ago >= 0; ago--) {
    const date = new Date(today - ago * DAY);
    const weekend = [0, 6].includes(date.getUTCDay()) ? 0.6 : 1;
    const growth = 0.8 + ((13 - ago) / 13) * 0.45;
    const day = date.toISOString().slice(0, 10);
    const amount = (base: number) => Math.max(1, Math.round(base * weekend * growth * (0.75 + random() * 0.5)));
    for (const { path, base } of paths) {
      const samples = Array.from({ length: 12 }, () => Math.round(24 + random() * 38 + (random() > 0.9 ? 70 * random() : 0)));
      rows.push({ day, kind: "pageview", key: SAMPLE_PREFIX + path, count: amount(base), samples, tokens: 0 });
    }
    for (const tool of MCP_TOOLS) {
      const count = amount(tools[tool]);
      const samples = Array.from({ length: 6 }, () => Math.round(12 + random() * 30));
      rows.push({ day, kind: "mcp", key: SAMPLE_PREFIX + tool, count, samples, tokens: tool === "cms_patch" ? count * Math.round(900 + random() * 500) : 0 });
    }
  }
  return rows;
}

/** Each entry is an edit that could have led to today's text. The "after" value is read from the live document. */
const EDITS: SeedEdit[] = SEED.sampleEdits;

export function buildSeed(manifest: SiteSchemaManifest, at: Date) {
  const stamp = (daysAgo: number, hour = 0) => new Date(at.getTime() - daysAgo * DAY - hour * 3_600_000).toISOString();
  const nowIso = at.toISOString();
  const facts = Object.fromEntries(manifest.facts.map((fact) => [fact.key, fact.value]));
  const knownPaths = ["/", "/blog", ...manifest.pages.map((page) => (page.slug === "home" ? "/" : `/${page.slug}`)), ...SEED.posts.map((post) => `/blog/${post.slug}`)];

  const pages = manifest.pages.map((page, i) => ({
    slug: page.slug, title: page.title, author: SEED.author, seo: JSON.stringify(page.seo), sections: JSON.stringify(page.sections), sort: i, at: stamp(13 - Math.min(i, 12)),
    score: evaluatePage({ title: page.title, seo: page.seo, sections: page.sections, schemas: manifest.sections, facts, theme: DEFAULT_THEME, knownPaths }).score,
  }));
  const posts = SEED.posts.map(({ daysAgo, ...post }) => {
    const input: BlogInput = { ...post, cover: null, author: manifest.site.name };
    return { input, daysAgo, score: evaluatePost(input).score, minutes: Math.max(1, Math.round(countWords(post.body) / 220)) };
  });

  const documents = new Map<string, { doc: unknown; rev: number; score: number | null; diff: (before: unknown, after: unknown) => FieldChange[] }>();
  for (const page of manifest.pages) {
    const doc = { title: page.title, seo: page.seo, sections: page.sections };
    const score = pages.find((row) => row.slug === page.slug)?.score ?? null;
    documents.set(`page:${page.slug}`, { doc, rev: 1, score, diff: (a, b) => diffPage(a as typeof doc, b as typeof doc, manifest.sections) });
  }
  for (const { input, score } of posts) documents.set(`blog:${input.slug}`, { doc: input, rev: 1, score, diff: (a, b) => diffPost(a as BlogInput, b as BlogInput) });
  documents.set("theme", { doc: DEFAULT_THEME, rev: 1, score: null, diff: (a, b) => diffTheme(a as typeof DEFAULT_THEME, b as typeof DEFAULT_THEME) });

  const snapshots = EDITS.flatMap((edit, i) => {
    const entry = documents.get(edit.target);
    if (!entry) return [];
    const value = getPointer(entry.doc, edit.path);
    if (value === undefined) return [];
    try {
      const earlier = applyPatch(entry.doc, [{ op: "replace", path: edit.path, value: edit.before }]).doc;
      const ops: JsonPatchOp[] = [{ op: "replace", path: edit.path, value }];
      const { reverseOps } = applyPatch(earlier, ops);
      return [{
        id: `snap_sample${i + 1}`, target: edit.target, label: edit.label, author: "Sample agent", ops: JSON.stringify(ops), reverse: JSON.stringify(reverseOps),
        changes: JSON.stringify(entry.diff(earlier, entry.doc)), rev: entry.rev, score: entry.score,
        tokens: Math.max(0, estimateTokens(JSON.stringify(entry.doc)) - estimateTokens(JSON.stringify(ops))), at: stamp(edit.daysAgo, i + 1),
      }];
    } catch {
      return [];
    }
  });

  return {
    modules: BUILT_IN_MODULES.map((slug, i) => ({ slug, id: `mod_${slug}`, ...MODULES[slug], sort: i * 10, at: nowIso })),
    pages,
    posts: posts.map(({ input, daysAgo, score, minutes }) => ({
      slug: input.slug, title: input.title, excerpt: input.excerpt, body: input.body, tags: JSON.stringify(input.tags), author: input.author,
      seo: JSON.stringify(input.seo), score, minutes, at: stamp(daysAgo),
    })),
    facts: manifest.facts.map((fact) => ({ key: fact.key, label: fact.label, type: fact.type, value: JSON.stringify(fact.value), at: nowIso })),
    refs: manifest.pages.flatMap((page) => [...new Set(collectFactRefs(page.sections, manifest.sections, page.seo).map((use) => use.key))].map((key) => ({ key, slug: page.slug }))),
    snapshots,
    telemetry: telemetry(at.getTime()).map((row) => ({ ...row, samples: JSON.stringify(row.samples) })),
    theme: JSON.stringify(DEFAULT_THEME),
    meta: [
      { key: "content_version", value: "1" },
      { key: "dropped_total", value: "0" },
      { key: "preview_secret", value: base64Url(randomBytes(32)) },
      { key: "sentinel_config", value: JSON.stringify(DEFAULT_SENTINEL) },
    ],
  };
}
