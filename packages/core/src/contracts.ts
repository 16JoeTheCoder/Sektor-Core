/**
 * Sektor v2 frozen contracts. Server, admin, public site and CLI all bind to this file.
 * Schemas are Zod 4; every type is inferred from its schema or declared next to it.
 */
import { z } from "zod";

/* ------------------------------------------------------------------ */
/* 1. Field, section, page and site schema                             */
/* ------------------------------------------------------------------ */

export const FIELD_TYPES = [
  "text", "textarea", "markdown", "number", "boolean", "color",
  "media", "select", "url", "array", "object", "fact_ref",
] as const;
export const fieldTypeSchema = z.enum(FIELD_TYPES);
export type FieldType = z.infer<typeof fieldTypeSchema>;

/** Keys and slugs. `keySchema` is for props/facts/fields, `slugSchema` for routes and modules. */
export const keySchema = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/);
export const slugSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/);

/**
 * One editable variable.
 * - `fields` is required when type is "object".
 * - `item` is required when type is "array" (item.type may be "object" with its own `fields`).
 * - `options` is required when type is "select".
 * - `min`/`max` mean value for number, length for strings, item count for arrays.
 * - `contrastWith` on a color field names a ThemeTokens key; the admin shows live APCA Lc against it.
 */
export interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  help?: string;
  placeholder?: string;
  default?: unknown;
  min?: number;
  max?: number;
  options?: { value: string; label: string }[];
  fields?: FieldDef[];
  item?: FieldDef;
  contrastWith?: string;
}
export const fieldDefSchema: z.ZodType<FieldDef> = z.lazy(() =>
  z.strictObject({
    key: keySchema,
    label: z.string().min(1).max(80),
    type: fieldTypeSchema,
    required: z.boolean().optional(),
    help: z.string().max(240).optional(),
    placeholder: z.string().max(160).optional(),
    default: z.unknown().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    options: z.array(z.strictObject({ value: z.string().max(80), label: z.string().max(80) })).max(64).optional(),
    fields: z.array(fieldDefSchema).max(48).optional(),
    item: fieldDefSchema.optional(),
    contrastWith: z.string().max(40).optional(),
  }),
);

/** Stored value of a "media" field. `url` is `/media/<key>`, a site path or https URL; "" means unset. */
export const mediaRefSchema = z.strictObject({
  assetId: z.string().max(64).optional(),
  url: z.string().max(2048),
  alt: z.string().max(300),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  focalX: z.number().min(0).max(1).optional(),
  focalY: z.number().min(0).max(1).optional(),
});
export type MediaRef = z.infer<typeof mediaRefSchema>;

export const propsSchema = z.record(z.string(), z.unknown());
export type Props = z.infer<typeof propsSchema>;

export interface SectionSchema {
  type: string;
  label: string;
  description: string;
  icon: string;
  fields: FieldDef[];
}
export const sectionSchemaSchema: z.ZodType<SectionSchema> = z.strictObject({
  type: slugSchema,
  label: z.string().min(1).max(80),
  description: z.string().max(240),
  icon: z.string().max(40),
  fields: z.array(fieldDefSchema).max(48),
});

/**
 * A section on a page.
 * `bindings` maps an RFC 6901 pointer inside props to a fact key; the resolved fact replaces that value.
 * Strings may also embed `{{facts.<key>}}` tokens. Both are resolved by `resolveSections`.
 */
export const sectionInstanceSchema = z.strictObject({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  type: slugSchema,
  props: propsSchema,
  bindings: z.record(z.string(), keySchema).optional(),
});
export type SectionInstance = z.infer<typeof sectionInstanceSchema>;

export const seoSchema = z.strictObject({
  title: z.string().max(200),
  description: z.string().max(400),
  ogImage: z.string().max(2048).optional(),
  noindex: z.boolean().optional(),
});
export type Seo = z.infer<typeof seoSchema>;

/** A page declared in sektor.schema.json; `sections` is its seed content. */
export interface PageSchema {
  slug: string;
  title: string;
  /** Section types editors may add. Omitted means every declared type. */
  allowedSections?: string[];
  seo: Seo;
  sections: SectionInstance[];
}
export const pageSchemaSchema: z.ZodType<PageSchema> = z.strictObject({
  slug: slugSchema,
  title: z.string().min(1).max(120),
  allowedSections: z.array(slugSchema).optional(),
  seo: seoSchema,
  sections: z.array(sectionInstanceSchema).max(64),
});

export interface NavLink { label: string; href: string }
const navLinkSchema = z.strictObject({ label: z.string().min(1).max(60), href: z.string().min(1).max(2048) });

export const factValueSchema = z.union([z.string().max(2000), z.number(), z.boolean()]);
export type FactValue = z.infer<typeof factValueSchema>;
export const factSeedSchema = z.strictObject({
  key: keySchema, value: factValueSchema, type: z.enum(["text", "number", "boolean", "url"]), label: z.string().min(1).max(80),
});
export type FactSeed = z.infer<typeof factSeedSchema>;

export interface SiteSchemaManifest {
  $schema?: string;
  version: number;
  site: { name: string; tagline: string; nav: NavLink[]; navCta: NavLink; footer: { note: string; links: NavLink[] } };
  /** Seed values for the canonical facts store. */
  facts: FactSeed[];
  sections: SectionSchema[];
  pages: PageSchema[];
}
export const siteSchemaManifestSchema: z.ZodType<SiteSchemaManifest> = z.strictObject({
  $schema: z.string().optional(),
  version: z.number().int().positive(),
  site: z.strictObject({
    name: z.string().min(1).max(80),
    tagline: z.string().max(200),
    nav: z.array(navLinkSchema).max(12),
    navCta: navLinkSchema,
    footer: z.strictObject({ note: z.string().max(300), links: z.array(navLinkSchema).max(16) }),
  }),
  facts: z.array(factSeedSchema).max(200),
  sections: z.array(sectionSchemaSchema).min(1).max(64),
  pages: z.array(pageSchemaSchema).min(1).max(256),
});

/* ------------------------------------------------------------------ */
/* 2. Policy, diff and validation results                              */
/* ------------------------------------------------------------------ */

/** `path` is an RFC 6901 pointer, e.g. `/sections/0/props/headline`. */
export interface ValidationIssue { path: string; message: string }

export type CheckStatus = "pass" | "warn" | "fail";
export interface PolicyCheck {
  id: "schema" | "seo" | "alt" | "links" | "contrast" | "facts" | "ids" | "content";
  label: string;
  status: CheckStatus;
  /** Points available and earned; the report score is the rounded weighted total. */
  weight: number;
  earned: number;
  detail: string;
  path?: string;
}
export interface PolicyReport {
  /** 0..100 */
  score: number;
  /** False when any check has status "fail"; publishing is then refused with POLICY_BLOCKED. */
  passed: boolean;
  checks: PolicyCheck[];
}

/** Plain-English field diff, e.g. { label: "Hero headline", kind: "changed" }. */
export interface FieldChange {
  path: string;
  label: string;
  kind: "added" | "removed" | "changed";
  before?: unknown;
  after?: unknown;
}

export const jsonPatchOpSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("add"), path: z.string(), value: z.unknown() }),
  z.strictObject({ op: z.literal("replace"), path: z.string(), value: z.unknown() }),
  z.strictObject({ op: z.literal("test"), path: z.string(), value: z.unknown() }),
  z.strictObject({ op: z.literal("remove"), path: z.string() }),
  z.strictObject({ op: z.literal("move"), from: z.string(), path: z.string() }),
  z.strictObject({ op: z.literal("copy"), from: z.string(), path: z.string() }),
]);
export type JsonPatchOp = z.infer<typeof jsonPatchOpSchema>;
export const PATCH_LIMITS = { maxOps: 64, maxBytes: 128 * 1024 } as const;

/* ------------------------------------------------------------------ */
/* 3. Content documents                                                */
/* ------------------------------------------------------------------ */

export type PublishStatus = "draft" | "published";

/** Slug "home" is served at "/". `_rev` increments on every write; writes must send the _rev they read. */
export interface PageDoc {
  slug: string;
  title: string;
  status: PublishStatus;
  _rev: number;
  draftSections: SectionInstance[];
  liveSections: SectionInstance[];
  seo: Seo;
  launchScore: number;
  updatedAt: string;
}
/** Returned by every single-page endpoint. */
export interface PageDetail extends PageDoc { report: PolicyReport; hasUnpublishedChanges: boolean }
export interface PageSummary {
  slug: string; title: string; status: PublishStatus; _rev: number; sectionCount: number;
  launchScore: number; updatedAt: string; hasUnpublishedChanges: boolean; sectionTypes: string[];
}
export const pageCreateSchema = z.strictObject({
  slug: slugSchema, title: z.string().min(1).max(120),
  sections: z.array(sectionInstanceSchema).max(64).optional(), seo: seoSchema.optional(),
});
export const pageUpdateSchema = z.strictObject({
  _rev: z.number().int(), title: z.string().min(1).max(120).optional(),
  draftSections: z.array(sectionInstanceSchema).max(64).optional(), seo: seoSchema.optional(),
});
export type PageCreate = z.infer<typeof pageCreateSchema>;
export type PageUpdate = z.infer<typeof pageUpdateSchema>;

export interface PageRevision {
  rev: number;
  slug: string;
  title: string;
  kind: "seed" | "save" | "publish" | "restore" | "agent" | "merge";
  author: string;
  createdAt: string;
  launchScore: number;
  sections: SectionInstance[];
  seo: Seo;
  /** Changes compared with the revision before it. */
  changes: FieldChange[];
}

export const blogInputSchema = z.strictObject({
  slug: slugSchema,
  title: z.string().min(1).max(160),
  excerpt: z.string().max(400),
  body: z.string().max(200_000),
  cover: mediaRefSchema.nullable(),
  tags: z.array(z.string().min(1).max(40)).max(12),
  author: z.string().max(80),
  seo: seoSchema,
});
export const blogUpdateSchema = blogInputSchema.partial().extend({ _rev: z.number().int() });
export type BlogInput = z.infer<typeof blogInputSchema>;
export type BlogUpdate = z.infer<typeof blogUpdateSchema>;
export interface BlogPost extends BlogInput {
  status: PublishStatus; _rev: number; seoScore: number; readingMinutes: number;
  publishedAt: string | null; updatedAt: string;
}

export interface MediaAsset {
  id: string; r2Key: string; url: string; contentHash: string; filename: string; mime: string;
  bytes: number; width: number; height: number;
  /** width / height, rounded to 4 decimals; 0 when unknown. */
  aspectRatio: number;
  /** 0..1 from the top-left corner. */
  focalX: number; focalY: number;
  alt: string; tags: string[];
  /** Page slugs, plus `blog/<slug>` for posts. Computed live on read. */
  usedIn: string[];
  createdAt: string;
}
export const mediaUpdateSchema = z.strictObject({
  focalX: z.number().min(0).max(1).optional(), focalY: z.number().min(0).max(1).optional(),
  alt: z.string().max(300).optional(), tags: z.array(z.string().min(1).max(40)).max(16).optional(),
  filename: z.string().min(1).max(160).optional(),
});
export type MediaUpdate = z.infer<typeof mediaUpdateSchema>;
export const MEDIA_LIMITS = { maxBytes: 10 * 1024 * 1024, freeQuotaBytes: 10 * 1024 ** 3 } as const;
export const MEDIA_MIMES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml"] as const;

export interface FactRecord {
  key: string; value: FactValue; type: "text" | "number" | "boolean" | "url";
  label: string; usedInPages: string[]; updatedAt: string;
}
/** PUT /api/settings/facts upserts the listed facts and deletes the keys in `remove`. */
export const factsUpdateSchema = z.strictObject({
  facts: z.array(factSeedSchema).max(200),
  remove: z.array(keySchema).max(200).optional(),
});
export type FactsUpdate = z.infer<typeof factsUpdateSchema>;

/* ------------------------------------------------------------------ */
/* 4. Modules                                                          */
/* ------------------------------------------------------------------ */

export const BUILT_IN_MODULES = ["dashboard", "pages", "media", "blog", "settings", "agents"] as const;
export type ModuleGroup = "workspace" | "content" | "system" | "custom";
/** `icon` is a lucide-react icon name in PascalCase, e.g. "LayoutDashboard". Unknown names fall back to "Box". */
export interface ModuleManifest {
  id: string; slug: string; label: string; icon: string; group: ModuleGroup; enabled: boolean;
  sortOrder: number; builtIn: boolean; fields: FieldDef[]; config: Record<string, unknown>;
  /** 0 for built-ins. */
  recordCount: number;
}
export const moduleCreateSchema = z.strictObject({
  slug: slugSchema, label: z.string().min(1).max(60), icon: z.string().max(40).default("Box"),
  fields: z.array(fieldDefSchema).min(1).max(48), config: z.record(z.string(), z.unknown()).default({}),
});
export type ModuleCreate = z.input<typeof moduleCreateSchema>;
/** Built-ins accept label, icon, enabled, sortOrder and config only. "dashboard" and "settings" cannot be disabled. */
export const moduleUpdateSchema = z.strictObject({
  label: z.string().min(1).max(60).optional(), icon: z.string().max(40).optional(), enabled: z.boolean().optional(),
  sortOrder: z.number().int().optional(), fields: z.array(fieldDefSchema).min(1).max(48).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type ModuleUpdate = z.infer<typeof moduleUpdateSchema>;
export interface ModuleRecord {
  id: string; moduleSlug: string; data: Props; _rev: number; status: PublishStatus; updatedAt: string;
}
export const recordCreateSchema = z.strictObject({ data: propsSchema, status: z.enum(["draft", "published"]).default("published") });
export const recordUpdateSchema = z.strictObject({ _rev: z.number().int(), data: propsSchema.optional(), status: z.enum(["draft", "published"]).optional() });
export type RecordCreate = z.input<typeof recordCreateSchema>;
export type RecordUpdate = z.infer<typeof recordUpdateSchema>;

/* ------------------------------------------------------------------ */
/* 5. Theme                                                            */
/* ------------------------------------------------------------------ */

const hexSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const THEME_FONTS = ["Space Grotesk", "Inter", "JetBrains Mono", "System"] as const;
export const themeTokensSchema = z.strictObject({
  canvas: hexSchema, surface: hexSchema, ink: hexSchema, muted: hexSchema,
  accent: hexSchema, accentInk: hexSchema, border: hexSchema,
  /** px */
  radius: z.number().min(0).max(32),
  fontDisplay: z.enum(THEME_FONTS), fontBody: z.enum(THEME_FONTS),
});
export type ThemeTokens = z.infer<typeof themeTokensSchema>;
export interface ContrastCheck { id: string; label: string; fg: keyof ThemeTokens; bg: keyof ThemeTokens; lc: number; required: number; pass: boolean }
export interface ThemeState { tokens: ThemeTokens; _rev: number; updatedAt: string; contrast: ContrastCheck[] }
export const themeUpdateSchema = z.strictObject({ _rev: z.number().int(), tokens: themeTokensSchema });

export const DEFAULT_THEME: ThemeTokens = {
  canvas: "#0B0B0D", surface: "#141418", ink: "#F3F1EC", muted: "#BEB8AD", accent: "#FF6A3D",
  accentInk: "#140707", border: "#2A2A31", radius: 4, fontDisplay: "Space Grotesk", fontBody: "Space Grotesk",
};
/** Body text needs |Lc| >= 60; display text and accents need |Lc| >= 45. Saving a failing theme returns CONTRAST_BLOCKED. */
export const THEME_CONTRAST_PAIRS: readonly { id: string; label: string; fg: keyof ThemeTokens; bg: keyof ThemeTokens; required: number }[] = [
  { id: "ink-canvas", label: "Text on canvas", fg: "ink", bg: "canvas", required: 60 },
  { id: "ink-surface", label: "Text on surface", fg: "ink", bg: "surface", required: 60 },
  { id: "muted-canvas", label: "Muted text on canvas", fg: "muted", bg: "canvas", required: 60 },
  { id: "muted-surface", label: "Muted text on surface", fg: "muted", bg: "surface", required: 60 },
  { id: "accent-canvas", label: "Accent on canvas", fg: "accent", bg: "canvas", required: 45 },
  { id: "accent-surface", label: "Accent on surface", fg: "accent", bg: "surface", required: 45 },
  { id: "accentInk-accent", label: "Button label on accent", fg: "accentInk", bg: "accent", required: 45 },
];

/* ------------------------------------------------------------------ */
/* 6. Auth, tokens, users                                              */
/* ------------------------------------------------------------------ */

/** owner: everything. editor: content, media, agents. viewer: read only. */
export const roleSchema = z.enum(["owner", "editor", "viewer"]);
export type Role = z.infer<typeof roleSchema>;
export interface AuthUser { id: string; email: string; name: string; role: Role; createdAt: string; lastLoginAt: string | null }
const emailSchema = z.email().max(254);
const passwordSchema = z.string().min(10).max(200);
export const setupSchema = z.strictObject({ email: emailSchema, password: passwordSchema, name: z.string().min(1).max(80) });
export const loginSchema = z.strictObject({ email: emailSchema, password: z.string().min(1).max(200) });
export const userCreateSchema = setupSchema.extend({ role: roleSchema });
/** POST /api/settings/users/:id/password — also signs that user out everywhere. */
export const passwordResetSchema = z.strictObject({ password: passwordSchema });
export interface AuthStatus { needsSetup: boolean; authenticated: boolean }

/** v2.4.0: `backlog:write` and `kb:read` are narrow scopes for personal tokens (any user may mint them for their own AI). */
export const TOKEN_SCOPES = ["mcp:tools:sektor", "admin:write", "repo:read", "repo:write", "backlog:write", "kb:read"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];
export interface ApiTokenInfo { id: string; name: string; prefix: string; scopes: TokenScope[]; createdAt: string; lastUsedAt: string | null; /** v2.4.0: set on personal tokens, which act as that user. */ ownerUserId?: string | null }
export const tokenCreateSchema = z.strictObject({ name: z.string().min(1).max(80), scopes: z.array(z.enum(TOKEN_SCOPES)).min(1) });
/** `token` (sk_live_…) is returned once, on creation, and never again. */
export interface ApiTokenCreated extends ApiTokenInfo { token: string }

/* ------------------------------------------------------------------ */
/* 7. Agents: snapshots, branches, sentinel                            */
/* ------------------------------------------------------------------ */

export interface SnapshotRecord {
  id: string;
  /** e.g. `page:home`, `theme`, `facts`, `blog:launch-notes`, `module:catalogue/<recordId>` */
  target: string;
  label: string;
  author: string;
  ops: JsonPatchOp[];
  reverseOps: JsonPatchOp[];
  changes: FieldChange[];
  revBefore: number;
  revAfter: number;
  scoreBefore: number | null;
  scoreAfter: number | null;
  /** Estimated tokens saved against resending the whole document. */
  tokensSaved: number;
  rolledBackAt: string | null;
  createdAt: string;
}
export interface MergeConflict { path: string; base: unknown; ours: unknown; theirs: unknown }
export interface BranchRecord {
  slug: string; label: string; status: "open" | "merged"; createdAt: string; updatedAt: string;
  entries: { pageSlug: string; baseRev: number; changes: FieldChange[]; conflicts: MergeConflict[] }[];
  /** Signed `/<slug>?branch=…&exp=…&sig=…` links, one per entry. */
  previewUrls: string[];
}
export const branchCreateSchema = z.strictObject({ slug: slugSchema, label: z.string().min(1).max(80), pages: z.array(slugSchema).min(1).max(20) });
/** `strategy` decides conflicting paths; without it, conflicts return MERGE_CONFLICT with MergeConflict[] in details. */
export const branchMergeSchema = z.strictObject({ strategy: z.enum(["ours", "theirs"]).optional() });

export type BreakageKind = "http_500" | "broken_media" | "schema_error" | "client_error" | "broken_link";
/** A cluster of one real fault. `brief` is an agent-ready summary of at most 250 tokens. */
export interface RepairPacket {
  id: string; kind: BreakageKind; path: string; title: string; count: number; firstSeen: string; lastSeen: string;
  brief: string;
  /** One-click fix the admin can offer: open a page, open media, or just resolve. */
  fix: { label: string; href: string | null };
  status: "open" | "resolved";
}
export const telemetryEventSchema = z.strictObject({
  kind: z.enum(["pageview", "vital", "http_404", "http_500", "broken_media", "schema_error", "client_error", "broken_link"]),
  path: z.string().max(2048),
  /** Milliseconds for pageview and vital events. */
  ms: z.number().nonnegative().max(120_000).optional(),
  detail: z.string().max(500).optional(),
});
export type TelemetryEvent = z.infer<typeof telemetryEventSchema>;
export const sentinelConfigSchema = z.strictObject({
  enabled: z.boolean(),
  /** Extra case-insensitive substrings to drop. */
  customPatterns: z.array(z.string().min(2).max(80)).max(50),
  /** Genuine faults in a cluster before it becomes an alert. */
  alertThreshold: z.number().int().min(1).max(100),
});
export type SentinelConfig = z.infer<typeof sentinelConfigSchema>;
export interface SentinelState { config: SentinelConfig; packets: RepairPacket[]; droppedTotal: number; builtInPatterns: string[] }

/* ------------------------------------------------------------------ */
/* 8. Dashboards                                                       */
/* ------------------------------------------------------------------ */

/** `day` is YYYY-MM-DD, oldest first, always 14 points. */
export interface DayPoint { day: string; views: number; p50: number; p95: number; mcpCalls: number; tokensSaved: number }
export interface Kpi { value: number; deltaPct: number; spark: number[] }
export interface DashboardOverview {
  siteName: string;
  /** Average launch score, minus penalties for open breakages. */
  healthScore: number;
  /** 0..100 share of passing theme contrast pairs. */
  apcaPassRate: number;
  kpis: { pages: Kpi; media: Kpi & { bytes: number; quotaBytes: number }; latencyP95: Kpi; tokenSavings: Kpi };
  series: DayPoint[];
  /** Modelled cost of one task: Sektor's 5 tools against a 26-tool CMS server. */
  tokenComparison: { task: string; sektor: number; naive: number }[];
  footprint: { slug: string; label: string; count: number }[];
  /** Genuine open breakages only. Empty means nominal. */
  alerts: RepairPacket[];
  recent: { id: string; action: string; target: string; actor: string; at: string }[];
  /** True while any part of `series` is seeded sample telemetry; the UI must label it. */
  sampleData: boolean;
}
export interface AgentsOverview {
  briefTokens: number; briefBudget: number; briefPreview: string;
  tools: { name: McpToolName; description: string; calls14d: number }[];
  latencySpark: number[];
  activeBranches: number;
  commits: { day: string; commits: number; tokensSaved: number }[];
  mcpUrl: string;
  sampleData: boolean;
}

/* ------------------------------------------------------------------ */
/* 9. MCP                                                              */
/* ------------------------------------------------------------------ */

export const MCP_TOOLS = ["site_brief", "cms_read", "cms_patch", "cms_verify", "cms_memory"] as const;
export type McpToolName = (typeof MCP_TOOLS)[number];
export const BRIEF_TOKEN_BUDGET = 380;

/**
 * POST /mcp (Streamable HTTP, JSON-RPC 2.0, JSON responses). Auth: `Bearer` token with scope mcp:tools:sektor,
 * or a signed-in owner/editor session from the same origin (used by the admin playground).
 * Tool results carry `structuredContent` plus the same JSON as one text content item.
 */
export const mcpInputs = {
  site_brief: z.strictObject({ refresh: z.boolean().optional() }),
  cms_read: z.strictObject({
    target: z.enum(["pages", "page", "section", "facts", "theme", "schema", "media", "blog", "post", "modules", "records", "repo_tree", "repo_file", "stock", "search"]),
    /** v2.4.0 search: hybrid keyword + meaning search over the knowledge index, limited to what the token may read. */
    query: z.string().max(500).optional(),
    /** v2.2: repository path for repo_file, or a sub-tree prefix for repo_tree. */
    path: z.string().max(400).optional(),
    /** v2.2: 1-based inclusive line slice for repo_file. */
    start: z.number().int().min(1).optional(),
    end: z.number().int().min(1).optional(),
    /** Page, post or module slug. */
    slug: z.string().max(64).optional(),
    /** Section id, or section type when target is "schema". */
    id: z.string().max(64).optional(),
    draft: z.boolean().optional(), format: z.enum(["json", "markdown"]).optional(), limit: z.number().int().min(1).max(50).optional(),
  }),
  cms_patch: z.strictObject({
    /** Ops apply to: page → {title, seo, sections}; theme → ThemeTokens; post → BlogInput; record → data. */
    mode: z.enum(["page", "theme", "post", "record", "repo_commit", "create_sector", "add_section", "stock_adjust"]),
    slug: z.string().max(64).optional(),
    /** Record id for mode "record". Omit it (with an `add` at path "") to create one. */
    id: z.string().max(64).optional(),
    /** Required by page, theme, post and record modes. */
    _rev: z.number().int().default(0),
    /** Required (at least one op) by page, theme, post and record modes. */
    ops: z.array(jsonPatchOpSchema).max(PATCH_LIMITS.maxOps).default([]),
    /** v2.2 repo_commit: files to write (content null deletes), commit message and target. */
    files: z.array(z.strictObject({ path: z.string().min(1).max(400), content: z.string().max(200_000).nullable() })).max(20).optional(),
    message: z.string().max(200).optional(),
    target: z.enum(["branch", "direct_main"]).optional(),
    /** v2.2 add_section: the section to append (or insert at `index`). */
    section: z.record(z.string(), z.unknown()).optional(),
    index: z.number().int().min(0).optional(),
    /** v2.2 create_sector: name, fields and optional seed records. */
    sector: z.record(z.string(), z.unknown()).optional(),
    /** v2.2 stock_adjust: SKU and signed quantity delta. */
    sku: z.string().max(64).optional(),
    delta: z.number().int().min(-1_000_000).max(1_000_000).optional(),
    reason: z.string().max(160).optional(),
    dryRun: z.boolean().optional(),
    publish: z.boolean().optional(),
    /** Write to this open branch instead of the draft. */
    branch: slugSchema.optional(),
    label: z.string().max(80).optional(),
  }),
  cms_verify: z.strictObject({ scope: z.enum(["site", "page", "theme"]), slug: z.string().max(64).optional() }),
  cms_memory: z.strictObject({
    action: z.enum(["query", "write_decision", "forget", "update_fact", "branch_list", "branch_create", "branch_merge", "branch_discard", "flight_sessions", "flight_rollback", "sentinel_list", "module_config", "remember", "backlog_submit", "backlog_list"]),
    /** Search text for query. */
    query: z.string().max(200).optional(),
    /** Decision topic, fact key, branch slug or module slug. */
    key: z.string().max(64).optional(),
    /** Decision text, fact value, or module config object. */
    value: z.unknown().optional(),
    /** Snapshot or decision id. */
    id: z.string().max(64).optional(),
    pages: z.array(slugSchema).max(20).optional(),
    strategy: z.enum(["ours", "theirs"]).optional(),
    limit: z.number().int().min(1).max(50).optional(),
  }),
} as const;
/** structuredContent of cms_patch. `snapshotId` is null for a dry run or a branch write. */
export interface PatchResult { dryRun: boolean; committed: boolean; published: boolean; snapshotId: string | null; _rev: number; changes: FieldChange[]; report: PolicyReport | null; scoreDelta: number }

/* ------------------------------------------------------------------ */
/* 10. REST envelope and route map                                     */
/* ------------------------------------------------------------------ */

export type ErrorCode =
  | "BAD_REQUEST" | "VALIDATION" | "UNAUTHORIZED" | "FORBIDDEN" | "CSRF" | "NOT_FOUND" | "CONFLICT" | "REV_CONFLICT"
  | "POLICY_BLOCKED" | "CONTRAST_BLOCKED" | "MERGE_CONFLICT" | "TOO_LARGE" | "UNSUPPORTED_MEDIA" | "RATE_LIMITED" | "SETUP_DONE" | "INTERNAL";
export interface ApiError { code: ErrorCode; message: string; details?: unknown }
export type ApiOk<T> = { ok: true; data: T };
export type ApiFail = { ok: false; error: ApiError };
export type ApiResponse<T> = ApiOk<T> | ApiFail;

export interface PublicSite { manifest: Pick<SiteSchemaManifest, "site">; theme: ThemeTokens; facts: Record<string, FactValue>; pages: { slug: string; title: string }[] }
/** Sections are already resolved (bindings and {{facts.*}} applied). */
export interface PublicPage { slug: string; title: string; seo: Seo; sections: SectionInstance[]; updatedAt: string; draft: boolean }
export type PublicPost = Omit<BlogPost, "_rev" | "seoScore">;

/**
 * Every REST route: `body` is the request JSON, `res` is `data` in the success envelope.
 * `:id` and `:slug` are path params. Statuses: 200, 201 on create, 400/401/403/404/409/413/415/422/429/500.
 * A Bearer token with scope admin:write is accepted on all /api routes except /api/tokens and /api/settings/users.
 * Cookie mutations require a same-origin `Origin` header (CSRF otherwise); Bearer requests do not.
 */
export interface ApiRoutes {
  "GET /api/auth/status": { res: AuthStatus };
  "POST /api/auth/setup": { body: z.infer<typeof setupSchema>; res: AuthUser };
  "POST /api/auth/login": { body: z.infer<typeof loginSchema>; res: AuthUser };
  "POST /api/auth/logout": { res: { signedOut: true } };
  "GET /api/auth/me": { res: AuthUser };

  "GET /api/tokens": { res: ApiTokenInfo[] };
  "POST /api/tokens": { body: z.infer<typeof tokenCreateSchema>; res: ApiTokenCreated };
  "DELETE /api/tokens/:id": { res: { deleted: true } };

  "GET /api/dashboard/overview": { res: DashboardOverview };

  /** Sorted by sortOrder; includes disabled modules. */
  "GET /api/modules": { res: ModuleManifest[] };
  "POST /api/modules": { body: ModuleCreate; res: ModuleManifest };
  "PUT /api/modules/:slug": { body: ModuleUpdate; res: ModuleManifest };
  /** Custom modules only; deletes its records too. */
  "DELETE /api/modules/:slug": { res: { deleted: true } };
  "POST /api/modules/reorder": { body: { slugs: string[] }; res: ModuleManifest[] };
  /** ?q= &limit= &offset= */
  "GET /api/modules/:slug/records": { res: { records: ModuleRecord[]; total: number } };
  "POST /api/modules/:slug/records": { body: RecordCreate; res: ModuleRecord };
  "PUT /api/modules/:slug/records/:id": { body: RecordUpdate; res: ModuleRecord };
  "DELETE /api/modules/:slug/records/:id": { res: { deleted: true } };

  "GET /api/pages": { res: PageSummary[] };
  "POST /api/pages": { body: PageCreate; res: PageDetail };
  "GET /api/pages/:slug": { res: PageDetail };
  "PUT /api/pages/:slug": { body: PageUpdate; res: PageDetail };
  "DELETE /api/pages/:slug": { res: { deleted: true } };
  /** Copies draftSections to liveSections. 422 POLICY_BLOCKED (details: PolicyReport) when the report fails. */
  "POST /api/pages/:slug/publish": { body: { _rev: number }; res: PageDetail };
  /** Newest first, at most 50. */
  "GET /api/pages/:slug/revisions": { res: PageRevision[] };
  /** Restores into the draft; `publish: true` also makes it live. */
  "POST /api/pages/:slug/revisions/:rev/restore": { body: { publish?: boolean }; res: PageDetail };
  "GET /api/schemas": { res: SiteSchemaManifest };
  /** Adds new pages and updates section schemas; never deletes pages or overwrites edited content. */
  "POST /api/schemas/sync": { body: SiteSchemaManifest; res: { added: string[]; changed: string[]; removed: string[] } };

  "GET /api/media": { res: { assets: MediaAsset[]; totalBytes: number; quotaBytes: number } };
  /** Multipart field "file" (optional "alt"), or a raw binary body with Content-Type and X-Filename. 200 + deduped when the hash exists. */
  "POST /api/media": { res: { asset: MediaAsset; deduped: boolean } };
  "PUT /api/media/:id": { body: MediaUpdate; res: MediaAsset };
  /** 409 CONFLICT (details: usedIn) while in use, unless ?force=1. */
  "DELETE /api/media/:id": { res: { deleted: true } };

  "GET /api/blog": { res: BlogPost[] };
  "GET /api/blog/:slug": { res: BlogPost };
  "POST /api/blog": { body: BlogInput; res: BlogPost };
  "PUT /api/blog/:slug": { body: BlogUpdate; res: BlogPost };
  "DELETE /api/blog/:slug": { res: { deleted: true } };
  "POST /api/blog/:slug/publish": { body: { _rev: number; unpublish?: boolean }; res: BlogPost };

  "GET /api/settings/theme": { res: ThemeState };
  "PUT /api/settings/theme": { body: z.infer<typeof themeUpdateSchema>; res: ThemeState };
  "GET /api/settings/facts": { res: FactRecord[] };
  "PUT /api/settings/facts": { body: FactsUpdate; res: { facts: FactRecord[]; affectedPages: string[] } };
  "GET /api/settings/users": { res: (AuthUser & { caps?: UserCap[] })[] };
  "POST /api/settings/users": { body: z.infer<typeof userCreateSchema>; res: AuthUser };
  "POST /api/settings/users/:id/password": { body: z.infer<typeof passwordResetSchema>; res: { reset: true } };
  /** The last owner cannot be deleted. */
  "DELETE /api/settings/users/:id": { res: { deleted: true } };

  "GET /api/agents/overview": { res: AgentsOverview };
  "GET /api/agents/snapshots": { res: SnapshotRecord[] };
  "POST /api/agents/rollback/:id": { res: SnapshotRecord };
  "GET /api/agents/branches": { res: BranchRecord[] };
  "POST /api/agents/branches": { body: z.infer<typeof branchCreateSchema>; res: BranchRecord };
  "POST /api/agents/branches/:slug/merge": { body: z.infer<typeof branchMergeSchema>; res: { merged: true; pages: string[] } };
  "DELETE /api/agents/branches/:slug": { res: { deleted: true } };
  "GET /api/agents/sentinel": { res: SentinelState };
  "POST /api/agents/sentinel": { body: SentinelConfig; res: SentinelState };
  "POST /api/agents/sentinel/purge-noise": { res: { purged: number } };
  "POST /api/agents/sentinel/:id/resolve": { res: { resolved: true } };

  "GET /api/public/site": { res: PublicSite };
  /** ?draft=1 needs a session. `Accept: text/markdown` returns Markdown without the envelope. */
  "GET /api/public/pages/:slug": { res: PublicPage };
  "GET /api/public/blog": { res: PublicPost[] };
  "GET /api/public/blog/:slug": { res: PublicPost };
  /** Body: one event or an array of at most 20. Always 202. */
  "POST /_sektor/telemetry": { body: TelemetryEvent | TelemetryEvent[]; res: { accepted: number; dropped: number } };

  /* v2.1.0 — Health, Admin Themes, Sectors Store, Auto-Updater & Atomic Revert */
  "GET /api/health": { res: HealthResponse };
  "GET /api/settings/admin-theme": { res: AdminThemeState };
  "PUT /api/settings/admin-theme": { body: AdminThemeUpdate; res: AdminThemeState };

  "GET /api/sectors/registry": { res: SectorRegistryResponse };
  "GET /api/sectors/registry/:slug": { res: SectorCatalogItem };
  "POST /api/sectors/install/:slug": { body?: SectorInstallInput; res: InstalledSectorState };
  "PATCH /api/sectors/install/:slug": { body: SectorPatchInput; res: InstalledSectorState };
  "DELETE /api/sectors/install/:slug": { res: { slug: string; uninstalled: true; purged: boolean } };
  "GET /api/public/sectors/:slug": { res: PublicSectorData };

  "POST /api/sectors/lead-forms/submit": { body: LeadFormSubmitInput; res: LeadFormSubmission };
  "PATCH /api/sectors/lead-forms/submissions/:id": { body: LeadFormStatusUpdate; res: ModuleRecord };

  "GET /api/versions/status": { res: VersionsStatus };
  "PUT /api/versions/config": { body: UpdaterConfigInput; res: UpdaterConfigStatus };
  "POST /api/versions/backups": { body?: { trigger?: BackupTrigger }; res: BackupRecord };
  "GET /api/versions/backups/:id/download": { res: BackupBundle };
  "POST /api/versions/upgrade": { body?: UpgradeRequestInput; res: UpgradeJobStatus };
  "GET /api/versions/jobs/:id": { res: UpgradeJobStatus };
  "POST /api/versions/revert": { body: RevertRequestInput; res: RevertResult };
}
export type RouteKey = keyof ApiRoutes;
export type RouteRes<K extends RouteKey> = ApiRoutes[K]["res"];
export type RouteBody<K extends RouteKey> = ApiRoutes[K] extends { body: infer B } ? B : undefined;

/* ------------------------------------------------------------------ */
/* 11. In-process boundaries                                           */
/* ------------------------------------------------------------------ */

/**
 * Exported by `apps/sektor/src/server/public.ts` as
 * `createPublicLoader(env: Env, request: Request): PublicLoader`.
 * Astro pages call it directly (same Worker, no fetch). `env` comes from "cloudflare:workers".
 */
export interface PublicLoader {
  site(): Promise<PublicSite>;
  /** Live content, or the draft when `draft` is true and canPreview() holds, or a signed branch when the request URL carries one. */
  page(slug: string, options?: { draft?: boolean }): Promise<PublicPage | null>;
  posts(): Promise<PublicPost[]>;
  post(slug: string, options?: { draft?: boolean }): Promise<PublicPost | null>;
  /** True when the request has a valid session cookie. */
  canPreview(): Promise<boolean>;
  /** Loads published records for an installed publicApi Sector. */
  sector?(slug: string): Promise<PublicSectorData>;
}

/** Pure functions exported by "@sektor/core"; safe to use in the browser. */
export interface CoreEngine {
  /** Signed APCA Lc. Accepts #rgb, #rrggbb, rgb() and hsl(). */
  apcaContrast(fg: string, bg: string): number;
  checkTheme(tokens: ThemeTokens): ContrastCheck[];
  validateFields(fields: FieldDef[], data: Props, basePath?: string): ValidationIssue[];
  hydrateDefaults(fields: FieldDef[], data?: Props): Props;
  resolveSections(sections: SectionInstance[], facts: Record<string, FactValue>): SectionInstance[];
  diffSections(before: SectionInstance[], after: SectionInstance[], schemas: SectionSchema[]): FieldChange[];
  evaluatePage(input: { title: string; seo: Seo; sections: SectionInstance[]; schemas: SectionSchema[]; facts: Record<string, FactValue>; theme: ThemeTokens; knownPaths: string[] }): PolicyReport;
  evaluatePost(post: Pick<BlogInput, "title" | "excerpt" | "body" | "cover" | "seo">): PolicyReport;
  estimateTokens(text: string): number;
}

/* ------------------------------------------------------------------ */
/* 12. Live preview protocol (window.postMessage, same origin only)    */
/* ------------------------------------------------------------------ */

/** Admin → iframe. Sections are the raw draft; the iframe resolves them with `facts`. */
export interface PreviewUpdateMessage {
  type: "SEKTOR_PREVIEW_UPDATE"; slug: string; sections: SectionInstance[]; facts: Record<string, FactValue>;
  theme?: ThemeTokens; selectedId?: string | null;
}
/** iframe → Admin when a section is clicked. */
export interface SectionSelectMessage { type: "SEKTOR_SECTION_SELECT"; slug: string; sectionId: string }
/** iframe → Admin once its listener is attached; the admin answers with an update. */
export interface PreviewReadyMessage { type: "SEKTOR_PREVIEW_READY"; slug: string }
/** v2.2: admin → iframe, turns the click-to-target crosshair on or off. */
export interface TargetModeMessage { type: "SEKTOR_TARGET_MODE"; on: boolean }
/** v2.2: iframe → admin, the element the user picked while target mode was on. */
export interface TargetPickedMessage { type: "SEKTOR_TARGET_PICKED"; slug: string; sectionId: string | null; fieldPath: string | null; selector: string; text: string }
/** v2.2: admin → iframe, asks for a compact viewport report. */
export interface InspectRequestMessage { type: "SEKTOR_INSPECT_REQUEST"; requestId: string }
/** v2.2: iframe → admin, the viewport report (sizes, visible sections, overflow, broken images). */
export interface InspectResultMessage {
  type: "SEKTOR_INSPECT_RESULT"; requestId: string; slug: string;
  viewport: { width: number; height: number; scrollY: number; scrollHeight: number };
  visibleSections: string[]; overflowX: number; brokenImages: number; consoleErrors: number;
}
/** v2.2: admin → iframe, smooth-scrolls to a section and pulses a highlight ring (Live Follow-Along). */
export interface ScrollToSectionMessage { type: "SEKTOR_SCROLL_TO_SECTION"; sectionId: string; highlight?: boolean }
export type PreviewMessage =
  | PreviewUpdateMessage | SectionSelectMessage | PreviewReadyMessage
  | TargetModeMessage | TargetPickedMessage | InspectRequestMessage | InspectResultMessage | ScrollToSectionMessage;
/** Public pages run in preview mode when the URL has `?sektor_preview=1` and the visitor has a session. */
export const PREVIEW_PARAM = "sektor_preview";

/* ------------------------------------------------------------------ */
/* 13. v2.1.0 — Fixed Admin Themes (APCA-verified single source)       */
/* ------------------------------------------------------------------ */

/** v2.2.0: four truly distinct built-in themes. Legacy v2.1 ids resolve through LEGACY_ADMIN_THEME_ALIASES. */
export const ADMIN_THEME_IDS = [
  "obsidian-ember",
  "nordic-vellum",
  "forest-terminal",
  "warm-sand",
] as const;
export const adminThemeIdSchema = z.enum(ADMIN_THEME_IDS);
export type AdminThemeId = z.infer<typeof adminThemeIdSchema>;

/** v2.1 theme ids kept working as clean aliases of the v2.2 built-ins. */
export const LEGACY_ADMIN_THEME_ALIASES = {
  "slate-blue": "obsidian-ember",
  "obsidian-carbon": "obsidian-ember",
  "midnight-cobalt": "forest-terminal",
  "architectural-vellum": "nordic-vellum",
  "crisp-paper": "nordic-vellum",
} as const satisfies Record<string, AdminThemeId>;
export type LegacyAdminThemeId = keyof typeof LEGACY_ADMIN_THEME_ALIASES;

/** Typography personality per theme, so the four presets differ in more than colour. */
export type AdminThemeFont = "grotesk" | "sans" | "mono";

export interface AdminThemeDef {
  id: AdminThemeId;
  name: string;
  mode: "dark" | "light";
  description: string;
  bg: string;
  nav: string;
  card: string;
  cardAlt: string;
  border: string;
  ink: string;
  muted: string;
  accent: string;
  accentInk: string;
  success: string;
  warning: string;
  danger: string;
  charts: readonly [string, string, string, string, string];
  /** Corner radius in px for cards and controls. */
  radius: number;
  font: AdminThemeFont;
}

export const ADMIN_THEMES: Record<AdminThemeId, AdminThemeDef> = {
  "obsidian-ember": {
    id: "obsidian-ember",
    name: "Obsidian Ember",
    mode: "dark",
    description: "Matte obsidian and carbon with warm bone ink and a signal-vermilion accent.",
    bg: "#0B0B0D",
    nav: "#101013",
    card: "#141418",
    cardAlt: "#1B1B20",
    border: "#2A2A31",
    ink: "#F3F1EC",
    muted: "#A8A39A",
    accent: "#E83B1F",
    accentInk: "#FFFFFF",
    success: "#4ADE80",
    warning: "#F5B544",
    danger: "#FF6B57",
    charts: ["#E83B1F", "#F3F1EC", "#F5B544", "#8E8A82", "#FF8A65"],
    radius: 6,
    font: "grotesk",
  },
  "nordic-vellum": {
    id: "nordic-vellum",
    name: "Nordic Vellum",
    mode: "light",
    description: "Cool drafting paper, pure white cards, navy ink and a blueprint-cobalt accent.",
    bg: "#F6F8FB",
    nav: "#FFFFFF",
    card: "#FFFFFF",
    cardAlt: "#EEF2F8",
    border: "#D5DEEA",
    ink: "#0B1220",
    muted: "#46536A",
    accent: "#0B43C6",
    accentInk: "#FFFFFF",
    success: "#047857",
    warning: "#B45309",
    danger: "#B91C1C",
    charts: ["#0B43C6", "#0284C7", "#047857", "#B45309", "#6D28D9"],
    radius: 10,
    font: "sans",
  },
  "forest-terminal": {
    id: "forest-terminal",
    name: "Forest Terminal",
    mode: "dark",
    description: "Deep pine and spruce with mint-ivory ink, emerald signals and amber warnings.",
    bg: "#08110E",
    nav: "#0B1713",
    card: "#0F1D18",
    cardAlt: "#14261F",
    border: "#1F3A30",
    ink: "#ECF6F1",
    muted: "#93B3A5",
    accent: "#10B981",
    accentInk: "#04120C",
    success: "#34D399",
    warning: "#F59E0B",
    danger: "#F87171",
    charts: ["#10B981", "#F59E0B", "#6EE7B7", "#ECF6F1", "#F87171"],
    radius: 2,
    font: "mono",
  },
  "warm-sand": {
    id: "warm-sand",
    name: "Warm Sand",
    mode: "light",
    description: "Tactile cream and linen with espresso ink and a terracotta-copper accent.",
    bg: "#F5F1E8",
    nav: "#FBF8F1",
    card: "#FFFDF9",
    cardAlt: "#EFE8DA",
    border: "#DCD1BD",
    ink: "#1A1714",
    muted: "#5E554A",
    accent: "#B4532A",
    accentInk: "#FFFFFF",
    success: "#3F7D3A",
    warning: "#9A5B07",
    danger: "#A8321E",
    charts: ["#B4532A", "#1A1714", "#3F7D3A", "#9A5B07", "#7B6A55"],
    radius: 14,
    font: "sans",
  },
} as const;

export const DEFAULT_ADMIN_THEME: AdminThemeId = "obsidian-ember";

/** Custom theme ids are `custom:<slug>` in the selection. */
export const CUSTOM_THEME_PREFIX = "custom:" as const;
export type AdminThemeSelection = AdminThemeId | `custom:${string}`;

/** Resolves a built-in id, a legacy alias or `custom:<id>` to its canonical selection; null when unknown. */
export function resolveAdminThemeSelection(value: unknown): AdminThemeSelection | null {
  if (typeof value !== "string") return null;
  if ((ADMIN_THEME_IDS as readonly string[]).includes(value)) return value as AdminThemeId;
  if (Object.hasOwn(LEGACY_ADMIN_THEME_ALIASES, value)) return LEGACY_ADMIN_THEME_ALIASES[value as LegacyAdminThemeId];
  if (/^custom:[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/.test(value)) return value as `custom:${string}`;
  return null;
}

export const adminThemeUpdateSchema = z.strictObject({
  themeId: z.string().max(64).refine((value) => resolveAdminThemeSelection(value) !== null, "Unknown admin theme."),
});
export type AdminThemeUpdate = z.infer<typeof adminThemeUpdateSchema>;
export interface AdminThemeState {
  themeId: AdminThemeSelection;
  updatedAt: string | null;
  /** Present when themeId is a custom theme. */
  custom?: CustomAdminTheme | null;
}

/* ------------------------------------------------------------------ */
/* 14. v2.1.0 — Tier 1 (Runtime) & Tier 2 (Code) Stackable Sectors     */
/* ------------------------------------------------------------------ */

export const SECTOR_TIERS = ["runtime", "code"] as const;
export const sectorTierSchema = z.enum(SECTOR_TIERS);
export type SectorTier = z.infer<typeof sectorTierSchema>;

export const SECTOR_CATEGORIES = [
  "commerce",
  "lead-gen",
  "location",
  "content",
  "seo",
  "operations",
] as const;
export const sectorCategorySchema = z.enum(SECTOR_CATEGORIES);
export type SectorCategory = z.infer<typeof sectorCategorySchema>;

export const SECTOR_VIEW_MODES = ["table", "cards", "inbox"] as const;
export const sectorViewModeSchema = z.enum(SECTOR_VIEW_MODES);
export type SectorViewMode = z.infer<typeof sectorViewModeSchema>;

export const sectorPreviewScreenSchema = z.strictObject({
  id: z.enum(["admin-table", "record-form", "public-output", "mcp-json"]),
  label: z.string().min(1).max(48),
  caption: z.string().max(240),
  sampleRecords: z.array(propsSchema).max(6).optional(),
  publicEndpoint: z.string().max(160).optional(),
  mcpExample: z.record(z.string(), z.unknown()).optional(),
});
export type SectorPreviewScreen = z.infer<typeof sectorPreviewScreenSchema>;

export const sectorChangelogEntrySchema = z.strictObject({
  version: z.string().min(1).max(32),
  date: z.string().min(4).max(32),
  notes: z.array(z.string().min(1).max(240)).min(1).max(12),
});
export type SectorChangelogEntry = z.infer<typeof sectorChangelogEntrySchema>;

export const sectorManifestSchema = z.strictObject({
  slug: slugSchema,
  name: z.string().min(1).max(64),
  tagline: z.string().min(1).max(140),
  description: z.string().min(1).max(1600),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  sektorCompat: z.string().min(1).max(48),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  tier: sectorTierSchema,
  category: sectorCategorySchema,
  icon: z.string().min(1).max(40),
  author: z.string().min(1).max(80),
  license: z.string().min(1).max(48),
  verified: z.boolean().default(true),
  featured: z.boolean().default(false),
  viewMode: sectorViewModeSchema,
  publicApi: z.boolean(),
  fields: z.array(fieldDefSchema).min(1).max(48),
  defaultConfig: z.record(z.string(), z.unknown()),
  features: z.array(z.string().min(1).max(160)).min(1).max(12),
  changelog: z.array(sectorChangelogEntrySchema).min(1).max(24),
  previewScreens: z.array(sectorPreviewScreenSchema).min(1).max(8),
  d1Footprint: z.string().min(1).max(120),
  permissions: z.array(z.string().min(1).max(80)).max(12),
  tags: z.array(z.string().min(1).max(32)).max(12),
});
export type SectorManifest = z.infer<typeof sectorManifestSchema>;

export const sectorRegistryDocumentSchema = z.strictObject({
  schemaVersion: z.number().int().positive(),
  updatedAt: z.string().min(4).max(64),
  sectors: z.array(sectorManifestSchema).max(200),
});
export type SectorRegistryDocument = z.infer<typeof sectorRegistryDocumentSchema>;

export interface InstalledSectorState {
  slug: string;
  version: string;
  tier: SectorTier;
  enabled: boolean;
  pinned: boolean;
  archived: boolean;
  config: Record<string, unknown>;
  installedAt: string;
  updatedAt: string;
  recordCount: number;
  manifest: SectorManifest;
}

export interface SectorCatalogItem extends SectorManifest {
  installed: boolean;
  installedState: InstalledSectorState | null;
  compatible: boolean;
  codeAvailable: boolean;
}

export interface SectorRegistryResponse {
  source: "remote" | "bundled";
  appVersion: string;
  sectors: SectorCatalogItem[];
  installed: InstalledSectorState[];
}

export const sectorInstallInputSchema = z.strictObject({
  pinned: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type SectorInstallInput = z.infer<typeof sectorInstallInputSchema>;

export const sectorPatchInputSchema = z.strictObject({
  enabled: z.boolean().optional(),
  pinned: z.boolean().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});
export type SectorPatchInput = z.infer<typeof sectorPatchInputSchema>;

export interface PublicSectorData {
  slug: string;
  name: string;
  installed: boolean;
  publicApi: boolean;
  records: ModuleRecord[];
}

/**
 * Injected into `createSektorApp({ codeSectors })` from `apps/sektor/src/sectors/server-registry.ts`.
 * Typed generically so `@sektor/core` stays runtime-agnostic (zero Hono import).
 */
export interface CodeSectorServerDef<TApp = unknown, THelpers = unknown> {
  slug: string;
  tier: "code";
  description: string;
  registerRoutes: (app: TApp, helpers: THelpers) => void;
}

export const leadFormSubmitSchema = z.strictObject({
  name: z.string().min(1).max(120),
  email: z.email().max(254),
  company: z.string().max(120).optional(),
  phone: z.string().max(48).optional(),
  subject: z.string().max(160).optional(),
  message: z.string().min(1).max(4000),
  sourcePath: z.string().max(256).optional(),
  /** Honeypot field — must be empty or omitted. */
  website: z.string().max(200).optional(),
});
export type LeadFormSubmitInput = z.infer<typeof leadFormSubmitSchema>;

export interface LeadFormSubmission {
  id: string;
  status: "new" | "replied" | "archived";
  createdAt: string;
  webhookDelivered: boolean;
}

export const leadFormStatusUpdateSchema = z.strictObject({
  status: z.enum(["new", "replied", "archived"]),
});
export type LeadFormStatusUpdate = z.infer<typeof leadFormStatusUpdateSchema>;

/* ------------------------------------------------------------------ */
/* 15. v2.1.0 — Auto-Updater, R2 Backups & Atomic Revert               */
/* ------------------------------------------------------------------ */

export const releaseChannelSchema = z.enum(["stable", "beta"]);
export type ReleaseChannel = z.infer<typeof releaseChannelSchema>;

export const releaseEntrySchema = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  channel: releaseChannelSchema,
  tag: z.string().min(1).max(64),
  releasedAt: z.string().min(4).max(64),
  minCompatVersion: z.string().max(32).optional(),
  breaking: z.boolean().default(false),
  notes: z.array(z.string().min(1).max(320)).min(1).max(20),
});
export type ReleaseEntry = z.infer<typeof releaseEntrySchema>;

export const releaseManifestSchema = z.strictObject({
  schemaVersion: z.number().int().positive(),
  latest: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
  latestBeta: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/).optional(),
  releases: z.array(releaseEntrySchema).min(1).max(100),
});
export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;

export const BACKUP_TRIGGERS = ["manual", "pre-upgrade", "pre-revert", "scheduled"] as const;
export const backupTriggerSchema = z.enum(BACKUP_TRIGGERS);
export type BackupTrigger = z.infer<typeof backupTriggerSchema>;

/** Tables explicitly excluded from backup/revert to preserve active auth & sessions. */
/** v2.4.0 adds capabilities (auth data), memory tombstones and the rebuildable knowledge index. */
export const BACKUP_EXCLUDED_TABLES = ["sektor_users", "sektor_sessions", "sektor_api_tokens", "sektor_user_caps", "sektor_memory_tombstones", "sektor_kb_chunks", "sektor_kb_fts", "sektor_index_queue"] as const;

export const backupBundleSchema = z.strictObject({
  schemaVersion: z.literal(1),
  appVersion: z.string().min(1).max(32),
  createdAt: z.string().min(4).max(64),
  trigger: backupTriggerSchema,
  tables: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))),
});
export type BackupBundle = z.infer<typeof backupBundleSchema>;

export interface BackupRecord {
  id: string;
  r2Key: string;
  appVersion: string;
  trigger: BackupTrigger;
  sha256: string;
  bytes: number;
  tableCounts: Record<string, number>;
  createdAt: string;
  createdBy: string;
}

export const updaterConfigInputSchema = z.strictObject({
  channel: releaseChannelSchema.optional(),
  autoBackup: z.boolean().optional(),
  githubRepo: z.string().max(160).optional(),
  githubWorkflow: z.string().max(120).optional(),
  githubToken: z.string().max(512).optional(),
  cfAccountId: z.string().max(120).optional(),
  cfScriptName: z.string().max(120).optional(),
  cfToken: z.string().max(512).optional(),
});
export type UpdaterConfigInput = z.infer<typeof updaterConfigInputSchema>;

export interface UpdaterConfigStatus {
  channel: ReleaseChannel;
  autoBackup: boolean;
  githubRepo: string;
  githubWorkflow: string;
  githubConfigured: boolean;
  cfAccountId: string;
  cfScriptName: string;
  cfConfigured: boolean;
  encryptionKeyHardened: boolean;
  updatedAt: string | null;
}

export const upgradeJobStepSchema = z.enum([
  "backing_up",
  "checking_compat",
  "dispatching",
  "completed",
  "manual_required",
  "failed",
]);
export type UpgradeJobStep = z.infer<typeof upgradeJobStepSchema>;

export interface UpgradeJobStatus {
  id: string;
  fromVersion: string;
  targetVersion: string;
  status: UpgradeJobStep;
  backupId: string | null;
  message: string;
  manualCommand?: string;
  workflowRunUrl?: string;
  startedAt: string;
  updatedAt: string;
}

export const upgradeRequestSchema = z.strictObject({
  targetVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/).optional(),
  skipBackup: z.boolean().optional(),
});
export type UpgradeRequestInput = z.infer<typeof upgradeRequestSchema>;

export const revertRequestSchema = z.strictObject({
  backupId: z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/),
  rollbackWorker: z.boolean().optional(),
});
export type RevertRequestInput = z.infer<typeof revertRequestSchema>;

export interface RevertResult {
  reverted: true;
  restoredBackupId: string;
  preRevertBackupId: string;
  restoredTables: Record<string, number>;
  workerRollbackTriggered: boolean;
  rollbackCommand?: string;
}

export interface VersionsStatus {
  currentVersion: string;
  latestVersion: string;
  latestRelease: ReleaseEntry | null;
  updateAvailable: boolean;
  channel: ReleaseChannel;
  releases: ReleaseEntry[];
  pbkdf2Iters: number;
  lastHashMs: number | null;
  config: UpdaterConfigStatus;
  backups: BackupRecord[];
  jobs: UpgradeJobStatus[];
}

export interface HealthResponse {
  ok: true;
  version: string;
  db: "ok" | "error";
  installedSectors: string[];
  pbkdf2Iters: number;
  /** v2.4.0: schema version in the database and the one this code expects; `probe` marks the read-only upgrade check. */
  schemaVersion?: number;
  codeSchemaVersion?: number;
  probe?: boolean;
}

/* ================================================================== */
/* v2.2.0 — append-only contract freeze                                */
/* ================================================================== */

/* ------------------------------------------------------------------ */
/* 16. Custom admin themes & sidebar                                   */
/* ------------------------------------------------------------------ */

export const customThemeTokensSchema = z.strictObject({
  bg: hexSchema, sidebar: hexSchema, card: hexSchema, border: hexSchema, ink: hexSchema,
  muted: hexSchema, accent: hexSchema, danger: hexSchema, success: hexSchema,
});
export type CustomThemeTokens = z.infer<typeof customThemeTokensSchema>;
export const customAdminThemeInputSchema = z.strictObject({
  id: slugSchema.refine((value) => value.length <= 48, "Theme id can be up to 48 characters."),
  name: z.string().min(1).max(48),
  mode: z.enum(["dark", "light"]),
  tokens: customThemeTokensSchema,
});
export type CustomAdminThemeInput = z.infer<typeof customAdminThemeInputSchema>;
export interface CustomAdminTheme extends CustomAdminThemeInput { createdAt: string; updatedAt: string }
/** APCA pairs a custom theme must pass before it can be saved: |Lc| >= 60 for body text, >= 45 for accents. */
export const CUSTOM_THEME_CONTRAST_PAIRS: readonly { id: string; label: string; fg: keyof CustomThemeTokens; bg: keyof CustomThemeTokens; required: number }[] = [
  { id: "ink-bg", label: "Text on background", fg: "ink", bg: "bg", required: 60 },
  { id: "ink-card", label: "Text on cards", fg: "ink", bg: "card", required: 60 },
  { id: "ink-sidebar", label: "Text in sidebar", fg: "ink", bg: "sidebar", required: 60 },
  { id: "muted-card", label: "Muted text on cards", fg: "muted", bg: "card", required: 45 },
  { id: "accent-card", label: "Accent on cards", fg: "accent", bg: "card", required: 45 },
  { id: "accent-bg", label: "Accent on background", fg: "accent", bg: "bg", required: 45 },
  { id: "danger-card", label: "Danger on cards", fg: "danger", bg: "card", required: 45 },
];
export interface CustomThemeContrast { id: string; label: string; lc: number; required: number; pass: boolean }

/** Urgent-only sidebar badges. Never passive counts. */
export const URGENT_ALERT_KINDS = ["stock_low", "stock_out", "sector_broken", "http_500", "lead_unaddressed"] as const;
export type UrgentAlertKind = (typeof URGENT_ALERT_KINDS)[number];
export interface UrgentAlert {
  id: string;
  kind: UrgentAlertKind;
  /** Sidebar item the badge belongs to: `store`, `settings`, `sector/<slug>`, `dashboard`… */
  navId: string;
  title: string;
  detail: string;
  href: string;
  severity: "critical" | "high";
}
export interface SidebarUrgentAlerts {
  total: number; byNav: Record<string, number>; alerts: UrgentAlert[];
  /** v2.3.0: open repair packets and the site name, so the Shell polls this endpoint alone. */
  alertCount: number; siteName: string;
}

export const sidebarPrefsSchema = z.strictObject({
  order: z.array(z.string().min(1).max(80)).max(80),
  hidden: z.array(z.string().min(1).max(80)).max(80),
  collapsed: z.boolean(),
});
export type SidebarPrefs = z.infer<typeof sidebarPrefsSchema>;
export const DEFAULT_SIDEBAR_PREFS: SidebarPrefs = { order: [], hidden: [], collapsed: false };

/* ------------------------------------------------------------------ */
/* 17. Native multi-language                                           */
/* ------------------------------------------------------------------ */

export const localeCodeSchema = z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/);
export const siteLocaleSchema = z.strictObject({ code: localeCodeSchema, label: z.string().min(1).max(40), nativeLabel: z.string().min(1).max(40) });
export type SiteLocale = z.infer<typeof siteLocaleSchema>;
export const siteI18nConfigSchema = z.strictObject({
  enabled: z.boolean(),
  defaultLocale: localeCodeSchema,
  locales: z.array(siteLocaleSchema).min(1).max(12),
}).refine((value) => value.locales.some((locale) => locale.code === value.defaultLocale), "The default locale must be one of the locales.")
  .refine((value) => new Set(value.locales.map((locale) => locale.code)).size === value.locales.length, "Locale codes must be unique.");
export type SiteI18nConfig = z.infer<typeof siteI18nConfigSchema>;
export const DEFAULT_I18N_CONFIG: SiteI18nConfig = { enabled: false, defaultLocale: "en", locales: [{ code: "en", label: "English", nativeLabel: "English" }] };
/** Common locales offered as one-click adds in Settings → Languages. */
export const LOCALE_PRESETS: readonly SiteLocale[] = [
  { code: "en", label: "English", nativeLabel: "English" },
  { code: "id", label: "Indonesian", nativeLabel: "Bahasa Indonesia" },
  { code: "ms", label: "Malay", nativeLabel: "Bahasa Melayu" },
  { code: "zh", label: "Chinese", nativeLabel: "中文" },
  { code: "ja", label: "Japanese", nativeLabel: "日本語" },
  { code: "es", label: "Spanish", nativeLabel: "Español" },
  { code: "fr", label: "French", nativeLabel: "Français" },
  { code: "de", label: "German", nativeLabel: "Deutsch" },
];
/**
 * A localized string value stored in props: `{ "$i18n": { "en": "Hello", "id": "Halo" } }`.
 * Plain strings stay valid and mean "the same in every locale".
 */
export const I18N_KEY = "$i18n" as const;
export interface LocalizedText { [I18N_KEY]: Record<string, string> }

/* ------------------------------------------------------------------ */
/* 18. Product catalogue templates & custom sectors                    */
/* ------------------------------------------------------------------ */

export const PRODUCT_TEMPLATE_IDS = [
  "tires-auto", "coffee-beverages", "kitchen-appliances", "apparel-fashion",
  "electronics-hardware", "real-estate", "services-b2b", "blank-custom",
] as const;
export const productTemplateIdSchema = z.enum(PRODUCT_TEMPLATE_IDS);
export type ProductTemplateId = z.infer<typeof productTemplateIdSchema>;
export interface ProductTemplate {
  id: ProductTemplateId;
  name: string;
  description: string;
  icon: string;
  fields: FieldDef[];
  sampleRecords: Props[];
}
export const applyTemplateSchema = z.strictObject({
  templateId: productTemplateIdSchema,
  /** "replace" swaps the field set; "merge" keeps existing custom fields and adds the template's. */
  strategy: z.enum(["replace", "merge"]).default("merge"),
  seedSamples: z.boolean().optional(),
});
export const sectorSchemaUpdateSchema = z.strictObject({ fields: z.array(fieldDefSchema).min(1).max(48) });
export const customSectorCreateSchema = z.strictObject({
  slug: slugSchema,
  name: z.string().min(1).max(64),
  icon: z.string().max(40).default("Box"),
  description: z.string().max(400).default(""),
  publicApi: z.boolean().default(false),
  fields: z.array(fieldDefSchema).min(1).max(48),
  seed: z.array(propsSchema).max(200).optional(),
});
export type CustomSectorCreate = z.input<typeof customSectorCreateSchema>;
export interface CustomSectorCreated { slug: string; seeded: number; ms: number; state: InstalledSectorState }

/* ------------------------------------------------------------------ */
/* 19. Stock manager & external sync connectors                         */
/* ------------------------------------------------------------------ */

export interface StockItem {
  id: string; sku: string; name: string; productRecordId?: string; qty: number; reserved: number;
  lowStockThreshold: number; unitCost?: number; location: string; updatedAt: string;
}
export const stockItemInputSchema = z.strictObject({
  sku: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  name: z.string().min(1).max(160),
  productRecordId: z.string().max(64).optional(),
  qty: z.number().int().min(0).max(100_000_000),
  reserved: z.number().int().min(0).max(100_000_000).default(0),
  lowStockThreshold: z.number().int().min(0).max(100_000_000).default(5),
  unitCost: z.number().min(0).max(1e12).optional(),
  location: z.string().max(80).default(""),
});
export type StockItemInput = z.input<typeof stockItemInputSchema>;
export const stockItemPatchSchema = stockItemInputSchema.partial();
export const stockBulkSchema = z.strictObject({
  updates: z.array(z.strictObject({
    id: z.string().max(64),
    qty: z.number().int().min(0).max(100_000_000).optional(),
    delta: z.number().int().min(-100_000_000).max(100_000_000).optional(),
    reserved: z.number().int().min(0).max(100_000_000).optional(),
    lowStockThreshold: z.number().int().min(0).max(100_000_000).optional(),
  })).min(1).max(500),
  reason: z.string().max(160).optional(),
});
export const STOCK_MOVEMENT_SOURCES = ["manual", "bulk", "import", "sync", "agent", "order"] as const;
export interface StockMovement {
  id: string; itemId: string; sku: string; delta: number; qtyAfter: number;
  source: (typeof STOCK_MOVEMENT_SOURCES)[number]; reason: string; actor: string; createdAt: string;
}
export const STOCK_PROVIDERS = ["accurate-online", "shopify", "woocommerce", "square", "stripe", "generic-rest"] as const;
export type StockProvider = (typeof STOCK_PROVIDERS)[number];
export const STOCK_SYNC_MODES = ["in_house", "external_pull", "bidirectional"] as const;
export type StockSyncMode = (typeof STOCK_SYNC_MODES)[number];
/** Stored connector. `apiKeyEnc` is AES-GCM ciphertext and is never returned by the API. */
export interface ExternalStockConnector {
  id: string; name: string; provider: StockProvider; syncMode: StockSyncMode; endpointUrl: string;
  authHeader: string; fieldMap: Record<string, string>; apiKeyEnc: string;
  lastSyncAt: string | null; lastSyncStatus: "never" | "ok" | "error"; lastSyncMessage: string; createdAt: string; updatedAt: string;
}
export type ExternalStockConnectorInfo = Omit<ExternalStockConnector, "apiKeyEnc"> & { hasApiKey: boolean };
export const stockConnectorInputSchema = z.strictObject({
  name: z.string().min(1).max(80),
  provider: z.enum(STOCK_PROVIDERS),
  syncMode: z.enum(STOCK_SYNC_MODES).default("external_pull"),
  endpointUrl: z.string().max(2048),
  authHeader: z.string().regex(/^[A-Za-z][A-Za-z0-9-]{0,63}$/).default("Authorization"),
  fieldMap: z.record(z.string().max(64), z.string().max(128)).default({}),
  apiKey: z.string().max(1024).optional(),
});
export type StockConnectorInput = z.input<typeof stockConnectorInputSchema>;
export interface StockSyncResult { connectorId: string; pulled: number; updated: number; created: number; movements: number; status: "ok" | "error"; message: string; at: string }

/* ------------------------------------------------------------------ */
/* 20. Redirects & webhooks automation                                  */
/* ------------------------------------------------------------------ */

export const redirectRuleInputSchema = z.strictObject({
  from: z.string().regex(/^\/[^\s?#]{0,511}$/),
  to: z.string().min(1).max(2048),
  status: z.union([z.literal(301), z.literal(302)]).default(301),
  enabled: z.boolean().default(true),
});
export type RedirectRuleInput = z.input<typeof redirectRuleInputSchema>;
export interface RedirectRule { id: string; from: string; to: string; status: 301 | 302; enabled: boolean; hits: number; lastHitAt: string | null; createdAt: string; updatedAt: string }

export const WEBHOOK_EVENTS = ["page.published", "stock.low", "lead.created", "record.written", "blog.published"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
export const webhookInputSchema = z.strictObject({
  name: z.string().min(1).max(80),
  url: z.string().max(2048),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length),
  enabled: z.boolean().default(true),
});
export type WebhookInput = z.input<typeof webhookInputSchema>;
/** `secret` (whsec_…) signs `X-Sektor-Signature: sha256=<hex HMAC of the raw body>`; shown in full once, on create. */
export interface WebhookHook { id: string; name: string; url: string; events: WebhookEvent[]; enabled: boolean; secretPrefix: string; createdAt: string; updatedAt: string }
export interface WebhookHookCreated extends WebhookHook { secret: string }
export interface WebhookDelivery {
  id: string; hookId: string; event: WebhookEvent; status: "delivered" | "failed" | "blocked"; httpStatus: number | null;
  signature: string; durationMs: number; error: string; payload: string; attempt: number; createdAt: string;
}

/* ------------------------------------------------------------------ */
/* 21. Sektor Operator harness                                          */
/* ------------------------------------------------------------------ */

export const LLM_PROVIDER_KINDS = ["anthropic", "opencode-go", "openai", "gemini", "openrouter", "custom"] as const;
export type LlmProviderKind = (typeof LLM_PROVIDER_KINDS)[number];
/** Wire format each provider speaks; "custom" chooses one of these. */
export type LlmWireFormat = "anthropic" | "openai" | "gemini";
/**
 * Provider presets. Every base URL already carries its version segment, so `${baseUrl}/models` lists models and the
 * stream proxy appends `/messages`, `/chat/completions` or `:streamGenerateContent`. No model is pre-chosen: the admin
 * fetches the live list (POST /api/operator/profiles/fetch-models) and the owner ticks the ones to enable.
 */
export const LLM_PROVIDER_PRESETS: Record<LlmProviderKind, { label: string; baseUrl: string; wire: LlmWireFormat; defaultModel: string; keyUrl: string; keySteps: readonly string[] }> = {
  anthropic: { label: "Anthropic", baseUrl: "https://api.anthropic.com/v1", wire: "anthropic", defaultModel: "", keyUrl: "https://console.anthropic.com/settings/keys",
    keySteps: ["Sign in to the Anthropic Console and add billing credit.", "Open Settings, API keys, and press Create key.", "Copy the key (it starts with sk-ant-) and paste it here."] },
  "opencode-go": { label: "OpenCode Go", baseUrl: "https://opencode.ai/inference/go/v1", wire: "openai", defaultModel: "", keyUrl: "https://opencode.ai/console",
    keySteps: ["Subscribe to OpenCode Go in the OpenCode console.", "Create a personal API key (or a service account key) in the console.", "Paste it here and press Fetch models."] },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", wire: "openai", defaultModel: "", keyUrl: "https://platform.openai.com/api-keys",
    keySteps: ["Sign in to the OpenAI platform and add a payment method.", "Open API keys and press Create new secret key.", "Copy the key (it starts with sk-) and paste it here."] },
  gemini: { label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta", wire: "gemini", defaultModel: "", keyUrl: "https://aistudio.google.com/app/apikey",
    keySteps: ["Sign in to Google AI Studio.", "Press Create API key and pick or create a Google Cloud project.", "Copy the key and paste it here."] },
  openrouter: { label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", wire: "openai", defaultModel: "", keyUrl: "https://openrouter.ai/keys",
    keySteps: ["Sign in to OpenRouter and add credits.", "Open Keys and press Create key.", "Copy the key (it starts with sk-or-) and paste it here."] },
  custom: { label: "Custom (OpenAI-compatible)", baseUrl: "", wire: "openai", defaultModel: "", keyUrl: "",
    keySteps: ["Find the OpenAI-compatible base URL in your provider's docs (it usually ends in /v1).", "Create an API key in that provider's dashboard.", "Paste both here and press Fetch models."] },
};
const modelIdSchema = z.string().min(1).max(160).regex(/^[\w.:/@+-]+$/, "Model ids use letters, digits and . : / @ + - _");
export const llmProfileInputSchema = z.strictObject({
  name: z.string().min(1).max(60),
  provider: z.enum(LLM_PROVIDER_KINDS),
  /** Legacy single model; v2.3.0 sends enabledModels + defaultModel. One of the three must name a model. */
  model: modelIdSchema.optional(),
  enabledModels: z.array(modelIdSchema).max(60).optional(),
  defaultModel: modelIdSchema.optional(),
  baseUrl: z.string().max(2048).optional(),
  wire: z.enum(["anthropic", "openai", "gemini"]).optional(),
  apiKey: z.string().max(2048).optional(),
  maxTokens: z.number().int().min(64).max(64_000).default(4096),
  isDefault: z.boolean().optional(),
});
export type LlmProfileInput = z.input<typeof llmProfileInputSchema>;
/** The key is stored AES-GCM encrypted and never echoed. */
export interface LlmProfileInfo {
  id: string; name: string; provider: LlmProviderKind; model: string; baseUrl: string; wire: LlmWireFormat;
  maxTokens: number; isDefault: boolean; hasKey: boolean; keyHint: string; createdAt: string; updatedAt: string;
  /** v2.3.0: every model the owner enabled (falls back to [model]) and the one a new turn uses (falls back to model). */
  enabledModels: string[]; defaultModel: string;
}
/** Live model discovery: either a draft provider (with the key typed in the form) or a saved profile. */
export const llmFetchModelsSchema = z.union([
  z.strictObject({ profileId: z.string().max(64) }),
  z.strictObject({ provider: z.enum(LLM_PROVIDER_KINDS), baseUrl: z.string().max(2048).optional(), wire: z.enum(["anthropic", "openai", "gemini"]).optional(), apiKey: z.string().max(2048).optional() }),
]);
export interface LlmModelInfo { id: string; name: string; contextWindow?: number; reasoning?: boolean }
export const OPERATOR_MODES = ["plan", "manual", "auto", "bypass"] as const;
export type OperatorMode = (typeof OPERATOR_MODES)[number];
/** Fifteen internal Operator tools (separate from the five public MCP tools). `plan` runs in the browser. v2.4.0 adds recall, memory and backlog. */
export const OPERATOR_TOOLS = ["pages", "sections", "sectors", "stock", "media", "blog", "site_config", "ops", "seo", "repo_code", "preview_inspect", "plan", "recall", "memory", "backlog"] as const;
export type OperatorToolName = (typeof OPERATOR_TOOLS)[number];
export type OperatorRisk = "read" | "write" | "destructive" | "protected";
export interface OperatorToolCall { id: string; name: OperatorToolName; args: Record<string, unknown> }

export const AGENT_FOCUS_KINDS = ["page", "blog", "media", "sector", "stock", "settings", "repo", "redirects", "webhooks"] as const;
export type AgentFocusKind = (typeof AGENT_FOCUS_KINDS)[number];
/** Emitted on every Operator tool call so the Live Follow-Along stage opens the exact tab the agent touches. */
export interface AgentFocusTarget {
  kind: AgentFocusKind; slug?: string; recordId?: string; sectionId?: string; fieldPath?: string;
  filePath?: string; line?: number; label: string; status: "reading" | "editing" | "applied";
}
/** Context for every "✦ Edit with Agent" launch button. */
export interface OperatorLaunchContext {
  source: "pages" | "blog" | "sectors" | "stock" | "media" | "settings" | "repo" | "palette";
  label: string;
  /** `@page:home#hero`, `@sector:product-catalogue/rec_1`, `@stock:SKU-1`, `@media:med_1`, `@repo:path` */
  targetRef: string;
  focusTarget: AgentFocusTarget;
  suggestedPrompt?: string;
}
/** What the agent proposes in Plan mode (the `plan.propose` tool). Nothing runs until the user approves it. */
export interface OperatorPlanChange { field: string; before?: string; after?: string }
export interface OperatorPlanStep { title: string; tool?: string; action?: string; target?: string; why?: string; risk?: string; args?: Record<string, unknown>; changes?: OperatorPlanChange[] }
export interface OperatorPlan { summary: string; steps: OperatorPlanStep[]; affected: string[]; questions: string[] }
export const OPERATOR_VISIBILITY = ["low", "medium", "high"] as const;
export type OperatorVisibility = (typeof OPERATOR_VISIBILITY)[number];
/** Normalises whatever a model sent to plan.propose. */
export function readOperatorPlan(args: Record<string, unknown>): OperatorPlan {
  const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : JSON.stringify(v));
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return {
    summary: str(args.summary),
    steps: list(args.steps).slice(0, 30).filter((x): x is Record<string, unknown> => !!x && typeof x === "object").map((x) => ({
      title: str(x.title) || `${str(x.tool)}.${str(x.action)}`, tool: str(x.tool) || undefined, action: str(x.action) || undefined, target: str(x.target) || undefined,
      why: str(x.why) || undefined, risk: str(x.risk) || undefined, args: x.args && typeof x.args === "object" ? (x.args as Record<string, unknown>) : undefined,
      changes: list(x.changes).filter((c): c is Record<string, unknown> => !!c && typeof c === "object").map((c) => ({ field: str(c.field), before: str(c.before), after: str(c.after) })),
    })),
    affected: list(args.affected).map(str).filter(Boolean).slice(0, 40),
    questions: list(args.questions).map(str).filter(Boolean).slice(0, 10),
  };
}

export interface OperatorMessage {
  role: "user" | "assistant" | "tool";
  text: string;
  thinking?: string;
  toolCalls?: OperatorToolCall[];
  toolCallId?: string;
  toolName?: OperatorToolName;
  isError?: boolean;
  focus?: AgentFocusTarget;
  turnId?: string;
  at: string;
}
export interface OperatorSession {
  id: string; title: string; profileId: string | null; mode: OperatorMode; locale: string;
  branch: string | null; messages: OperatorMessage[]; createdAt: string; updatedAt: string;
}
export type OperatorSessionSummary = Omit<OperatorSession, "messages"> & { messageCount: number };
export const operatorSessionInputSchema = z.strictObject({
  title: z.string().min(1).max(120).optional(),
  profileId: z.string().max(64).nullable().optional(),
  mode: z.enum(OPERATOR_MODES).optional(),
  locale: localeCodeSchema.optional(),
  branch: slugSchema.nullable().optional(),
  messages: z.array(z.record(z.string(), z.unknown())).max(400).optional(),
});
/** What one turn touched; `rewind` restores every snapshot atomically. */
export interface OperatorTurnCheckpoint {
  turnId: string; sessionId: string; status: "open" | "committed" | "rewound";
  snapshot: Record<string, Array<Record<string, unknown>>>; touched: string[]; createdAt: string; updatedAt: string;
}
export const CHECKPOINT_SCOPES = ["pages", "facts", "theme", "sectors", "stock", "blog"] as const;
export const checkpointBeginSchema = z.strictObject({
  sessionId: z.string().max(64),
  scopes: z.array(z.enum(CHECKPOINT_SCOPES)).min(1).max(CHECKPOINT_SCOPES.length).default([...CHECKPOINT_SCOPES]),
});
/** One Operator tool call, carried out server-side through the normal REST routes. */
export interface OperatorToolRequest {
  call: { name: string; args: Record<string, unknown> };
  mode: OperatorMode;
  approved?: boolean;
  branch?: string | null;
  /** The open turn checkpoint (lazy copy-on-write). */
  turnId?: string;
}
export interface OperatorToolResult { result: unknown; focus: AgentFocusTarget; risk: OperatorRisk }
export const SLASH_PLAYBOOK_SEEDS = ["translate-id", "seo-audit", "new-promo", "build-sector", "restock-check", "write-post", "new-page", "new-product", "launch-check"] as const;
export interface SlashPlaybook { id: string; command: string; title: string; description: string; prompt: string; mode: OperatorMode; builtIn: boolean; createdAt: string }
export const playbookInputSchema = z.strictObject({
  command: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
  title: z.string().min(1).max(80),
  description: z.string().max(240).default(""),
  prompt: z.string().min(1).max(4000),
  mode: z.enum(OPERATOR_MODES).default("auto"),
});
export const operatorStreamSchema = z.strictObject({
  sessionId: z.string().max(64),
  profileId: z.string().max(64).optional(),
  /** One-click model switch: must be one of the profile's enabled models. */
  model: modelIdSchema.optional(),
  system: z.string().max(24_000),
  messages: z.array(z.strictObject({
    role: z.enum(["user", "assistant", "tool"]),
    text: z.string().max(60_000),
    toolCalls: z.array(z.strictObject({ id: z.string().max(80), name: z.enum(OPERATOR_TOOLS), args: z.record(z.string(), z.unknown()) })).max(16).optional(),
    toolCallId: z.string().max(80).optional(),
    toolName: z.enum(OPERATOR_TOOLS).optional(),
  })).min(1).max(120),
  tools: z.boolean().default(true),
});
/** Normalized SSE events streamed by POST /api/operator/stream (`event: <type>` + `data: <json>`). */
export type OperatorStreamEvent =
  | { type: "thinking_delta"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "tool_call"; call: OperatorToolCall }
  | { type: "usage"; inputTokens: number; outputTokens: number }
  | { type: "done"; stopReason: string }
  | { type: "error"; message: string };
/** Steps the browser engine runs before it asks the user to Continue. */
export const OPERATOR_LOOP_LIMIT = 12;

/* ------------------------------------------------------------------ */
/* 22. Tier A primitives, Tier B block trees, Tier C repo API           */
/* ------------------------------------------------------------------ */

export const TIER_A_PRIMITIVES = [
  "hero-monolith", "brutalist-grid", "bento-grid", "split-media", "stat-bar", "comparison-table",
  "pricing-cards", "faq-accordion", "testimonial-strip", "gallery-grid", "cta-banner", "rich-markdown",
] as const;
export type TierAPrimitiveType = (typeof TIER_A_PRIMITIVES)[number];
/** Section type that carries a sanitized Tier B tree in `props.tree`. */
export const BLOCK_TREE_SECTION = "block-tree" as const;
export const BLOCK_NODE_TYPES = ["stack", "grid", "card", "heading", "text", "badge", "metric", "button", "image", "divider", "spacer"] as const;
export type BlockNodeType = (typeof BLOCK_NODE_TYPES)[number];
export const BLOCK_LIMITS = { maxDepth: 6, maxNodes: 80, maxText: 2000 } as const;
/** Sanitized AST: no raw HTML, no event attributes, no `javascript:` links. Validated by `sanitizeBlockTree`. */
export interface BlockNode {
  type: BlockNodeType;
  /** heading level (1-4), text, badge/metric label, button label, image alt */
  text?: string;
  /** metric value */
  value?: string;
  level?: 1 | 2 | 3 | 4;
  href?: string;
  src?: string;
  width?: number;
  height?: number;
  /** grid columns 1-6 */
  columns?: number;
  gap?: "none" | "sm" | "md" | "lg";
  align?: "start" | "center" | "end";
  tone?: "default" | "muted" | "accent" | "inverse";
  size?: "sm" | "md" | "lg" | "xl";
  children?: BlockNode[];
}

export const REPO_SCOPES = ["repo:read", "repo:write"] as const;
export interface RepoConfigStatus { allowDirectMainCommit: boolean; allowCorePathEdits: boolean; defaultBranch: string; githubRepo: string; githubConfigured: boolean; mock: boolean }
export const repoConfigInputSchema = z.strictObject({
  allowDirectMainCommit: z.boolean().optional(),
  allowCorePathEdits: z.boolean().optional(),
  defaultBranch: z.string().regex(/^[A-Za-z0-9._/-]{1,100}$/).optional(),
});
export type RepoPathClass = "site" | "core" | "config";
export interface RepoTreeEntry { path: string; type: "blob" | "tree"; size: number; class: RepoPathClass }
export interface RepoTreeResponse { ref: string; entries: RepoTreeEntry[]; compactMap: string; mapTokens: number; truncated: boolean; cached: boolean }
export interface RepoFilePayload { path: string; ref: string; class: RepoPathClass; content: string; startLine: number; endLine: number; totalLines: number; sha: string }
export const repoCommitRequestSchema = z.strictObject({
  message: z.string().min(1).max(200),
  files: z.array(z.strictObject({ path: z.string().min(1).max(400), content: z.string().max(200_000).nullable() })).min(1).max(20),
  target: z.enum(["branch", "direct_main"]).default("branch"),
  branch: z.string().regex(/^[A-Za-z0-9._/-]{1,100}$/).optional(),
  dryRun: z.boolean().optional(),
});
export type RepoCommitRequest = z.input<typeof repoCommitRequestSchema>;
export interface RepoCommitResult {
  dryRun: boolean; target: "branch" | "direct_main"; branch: string; commitSha: string | null; prUrl: string | null;
  files: { path: string; class: RepoPathClass; action: "write" | "delete" }[];
}

/* ------------------------------------------------------------------ */
/* 23. v2.2.0 route map additions (interface merge, append only)        */
/* ------------------------------------------------------------------ */

export interface ApiRoutes {
  "GET /api/operator/profiles": { res: LlmProfileInfo[] };
  "POST /api/operator/profiles": { body: LlmProfileInput; res: LlmProfileInfo };
  "PUT /api/operator/profiles/:id": { body: Partial<LlmProfileInput>; res: LlmProfileInfo };
  "POST /api/operator/profiles/fetch-models": { body: z.input<typeof llmFetchModelsSchema>; res: { models: LlmModelInfo[] } };
  "DELETE /api/operator/profiles/:id": { res: { deleted: true } };
  /** text/event-stream of OperatorStreamEvent; one model turn, the browser runs the tool loop. */
  "POST /api/operator/stream": { body: z.input<typeof operatorStreamSchema>; res: never };
  "POST /api/operator/tool": { body: OperatorToolRequest; res: OperatorToolResult };
  "GET /api/operator/sessions": { res: OperatorSessionSummary[] };
  "POST /api/operator/sessions": { body: z.input<typeof operatorSessionInputSchema>; res: OperatorSession };
  "GET /api/operator/sessions/:id": { res: OperatorSession };
  "PUT /api/operator/sessions/:id": { body: z.input<typeof operatorSessionInputSchema>; res: OperatorSession };
  "DELETE /api/operator/sessions/:id": { res: { deleted: true } };
  "GET /api/operator/playbooks": { res: SlashPlaybook[] };
  "POST /api/operator/playbooks": { body: z.input<typeof playbookInputSchema>; res: SlashPlaybook };
  "DELETE /api/operator/playbooks/:id": { res: { deleted: true } };
  "POST /api/operator/checkpoints/begin": { body: z.input<typeof checkpointBeginSchema>; res: { turnId: string; scopes: string[] } };
  "GET /api/operator/checkpoints/:turnId": { res: { turnId: string; sessionId: string; status: OperatorTurnCheckpoint["status"]; scopes: string[]; snapshotBytes: number; createdAt: string } };
  "POST /api/operator/checkpoints/:turnId/commit": { body?: { touched?: string[] }; res: OperatorTurnCheckpoint };
  "POST /api/operator/checkpoints/:turnId/rewind": { res: { rewound: true; restored: Record<string, number> } };

  "GET /api/sectors/templates": { res: ProductTemplate[] };
  "POST /api/sectors/:slug/apply-template": { body: z.input<typeof applyTemplateSchema>; res: InstalledSectorState };
  "PUT /api/sectors/:slug/schema": { body: z.infer<typeof sectorSchemaUpdateSchema>; res: InstalledSectorState };
  "POST /api/sectors/custom": { body: CustomSectorCreate; res: CustomSectorCreated };

  "GET /api/settings/i18n": { res: SiteI18nConfig };
  "PUT /api/settings/i18n": { body: SiteI18nConfig; res: SiteI18nConfig };
  "GET /api/settings/custom-themes": { res: CustomAdminTheme[] };
  "POST /api/settings/custom-themes": { body: CustomAdminThemeInput; res: CustomAdminTheme };
  "PUT /api/settings/custom-themes/:id": { body: CustomAdminThemeInput; res: CustomAdminTheme };
  "DELETE /api/settings/custom-themes/:id": { res: { deleted: true } };
  "GET /api/settings/sidebar": { res: SidebarPrefs };
  "PUT /api/settings/sidebar": { body: SidebarPrefs; res: SidebarPrefs };
  "GET /api/alerts/urgent": { res: SidebarUrgentAlerts };

  "GET /api/sectors/stock-manager/items": { res: { items: StockItem[]; total: number } };
  "POST /api/sectors/stock-manager/items": { body: StockItemInput; res: StockItem };
  "PUT /api/sectors/stock-manager/items/:id": { body: Partial<StockItemInput>; res: StockItem };
  "DELETE /api/sectors/stock-manager/items/:id": { res: { deleted: true } };
  "PATCH /api/sectors/stock-manager/items/bulk": { body: z.input<typeof stockBulkSchema>; res: { items: StockItem[]; movements: number } };
  "GET /api/sectors/stock-manager/movements": { res: StockMovement[] };
  "GET /api/sectors/stock-manager/export.csv": { res: never };
  "POST /api/sectors/stock-manager/import": { body: { csv: string }; res: { created: number; updated: number; errors: string[] } };
  "GET /api/sectors/stock-manager/connectors": { res: ExternalStockConnectorInfo[] };
  "POST /api/sectors/stock-manager/connectors": { body: StockConnectorInput; res: ExternalStockConnectorInfo };
  "PUT /api/sectors/stock-manager/connectors/:id": { body: Partial<StockConnectorInput>; res: ExternalStockConnectorInfo };
  "DELETE /api/sectors/stock-manager/connectors/:id": { res: { deleted: true } };
  "POST /api/sectors/stock-manager/connectors/:id/sync": { res: StockSyncResult };

  "GET /api/sectors/redirects-manager/rules": { res: RedirectRule[] };
  "POST /api/sectors/redirects-manager/rules": { body: RedirectRuleInput; res: RedirectRule };
  "PUT /api/sectors/redirects-manager/rules/:id": { body: Partial<RedirectRuleInput>; res: RedirectRule };
  "DELETE /api/sectors/redirects-manager/rules/:id": { res: { deleted: true } };

  "GET /api/sectors/webhooks-automation/hooks": { res: WebhookHook[] };
  "POST /api/sectors/webhooks-automation/hooks": { body: WebhookInput; res: WebhookHookCreated };
  "PUT /api/sectors/webhooks-automation/hooks/:id": { body: Partial<WebhookInput>; res: WebhookHook };
  "DELETE /api/sectors/webhooks-automation/hooks/:id": { res: { deleted: true } };
  "POST /api/sectors/webhooks-automation/hooks/:id/test": { res: WebhookDelivery };
  "GET /api/sectors/webhooks-automation/deliveries": { res: WebhookDelivery[] };
  "POST /api/sectors/webhooks-automation/deliveries/:id/replay": { res: WebhookDelivery };

  "GET /api/repo/config": { res: RepoConfigStatus };
  "PUT /api/repo/config": { body: z.infer<typeof repoConfigInputSchema>; res: RepoConfigStatus };
  "GET /api/repo/tree": { res: RepoTreeResponse };
  "GET /api/repo/file": { res: RepoFilePayload };
  "POST /api/repo/commit": { body: RepoCommitRequest; res: RepoCommitResult };
}

/** v2.2: the public site also carries its language config (merged into the v2.0 PublicSite). */
/** v2.2: the site languages and the locale picked for this request (?lang, cookie, then default). */
export interface PublicSite { i18n?: SiteI18nConfig; locale?: string }

/* ------------------------------------------------------------------ */
/* 24. Upgrade preflight (v2.2.1)                                       */
/* ------------------------------------------------------------------ */

/** One thing the GitHub upgrade path needs. `ok: null` means it could not be checked with this token. */
export interface UpgradePreflightCheck { id: "config" | "repo" | "push" | "workflow" | "tag" | "secrets"; label: string; ok: boolean | null; detail: string; fix?: string }
export interface UpgradePreflight { ready: boolean; repo: string; workflow: string; branch: string | null; upstream: string; tag: string; checks: UpgradePreflightCheck[] }
export interface UpgradeJobStatus { failedStep?: "backup" | "compat" | "dispatch" | "verify" }
export interface ApiRoutes {
  "POST /api/versions/github/check": { body?: { targetVersion?: string }; res: UpgradePreflight };
}

/* ------------------------------------------------------------------ */
/* 25. SEO configuration and audits (v2.2.1)                            */
/* ------------------------------------------------------------------ */

const seoPath = z.string().regex(/^\/[^\s\\]{0,200}$/);
export const seoConfigSchema = z.strictObject({
  titleTemplate: z.string().max(80).default("%s"),
  defaultDescription: z.string().max(200).default(""),
  defaultOgImage: z.string().max(500).default(""),
  twitterHandle: z.string().regex(/^@?[A-Za-z0-9_]{0,15}$/).default(""),
  organization: z.strictObject({
    type: z.enum(["Organization", "LocalBusiness", "Person"]).default("Organization"),
    name: z.string().max(120).default(""),
    logo: z.string().max(500).default(""),
    sameAs: z.array(z.string().regex(/^https:\/\/[^\s\\]+$/).max(300)).max(8).default([]),
  }).default({ type: "Organization", name: "", logo: "", sameAs: [] }),
  robots: z.strictObject({
    indexSite: z.boolean().default(true),
    disallow: z.array(seoPath).max(20).default(["/admin", "/api/", "/preview/"]),
    aiCrawlers: z.enum(["allow", "block"]).default("allow"),
  }).default({ indexSite: true, disallow: ["/admin", "/api/", "/preview/"], aiCrawlers: "allow" }),
  sitemap: z.strictObject({
    enabled: z.boolean().default(true),
    includeBlog: z.boolean().default(true),
    includePlugins: z.boolean().default(true),
    exclude: z.array(seoPath).max(50).default([]),
  }).default({ enabled: true, includeBlog: true, includePlugins: true, exclude: [] }),
  autoConfiguredAt: z.string().nullable().default(null),
});
export type SeoConfig = z.infer<typeof seoConfigSchema>;
export interface SeoIssue { id: string; severity: "error" | "warn" | "info"; message: string; fix?: { field: "title" | "description" | "ogImage" | "noindex"; value: string | boolean } }
export interface SeoPageAudit { slug: string; path: string; title: string; seoTitle: string; description: string; score: number; issues: SeoIssue[] }
export interface SeoAudit { score: number; checkedAt: string; site: SeoIssue[]; pages: SeoPageAudit[] }
export interface SeoAutoconfigResult { config: SeoConfig; changed: string[]; fixedPages: string[]; published: string[] }
export interface PublicSite { seo?: SeoConfig }
export interface ApiRoutes {
  "GET /api/seo/config": { res: SeoConfig };
  "PUT /api/seo/config": { body: Partial<SeoConfig>; res: SeoConfig };
  "GET /api/seo/audit": { res: SeoAudit };
  "POST /api/seo/autoconfig": { body?: { publish?: boolean }; res: SeoAutoconfigResult };
  "POST /api/seo/fix": { body: { slug: string; issueIds?: string[]; publish?: boolean }; res: SeoPageAudit };
}

/* ------------------------------------------------------------------ */
/* v2.4.0 — capabilities, memory, knowledge index, Next Pass, direct upgrade */
/* ------------------------------------------------------------------ */

/** Extra powers granted per user beside the role. Owners hold every capability implicitly. */
export const USER_CAPS = ["backlog.review", "code.maintain", "memory.curate"] as const;
export type UserCap = (typeof USER_CAPS)[number];
export const userCapsSchema = z.strictObject({ caps: z.array(z.enum(USER_CAPS)).max(USER_CAPS.length) });
export interface UserCapsInfo { userId: string; caps: UserCap[] }
export const reauthSchema = z.strictObject({ password: z.string().min(1).max(200) });
export const personalTokenCreateSchema = z.strictObject({ name: z.string().min(1).max(80), scopes: z.array(z.enum(["backlog:write", "kb:read"])).min(1).max(2) });

/* ---------------- memory ---------------- */
export const MEMORY_KINDS = ["fact", "preference", "decision", "procedure", "episode"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export const MEMORY_SOURCES = ["stated", "inferred", "imported"] as const;
export type MemorySource = (typeof MEMORY_SOURCES)[number];
export const MEMORY_STATUSES = ["active", "proposed", "superseded"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];
/** What a caller names: `user` means "only me" and is stored as `user:<their id>`. */
export const MEMORY_SCOPE_INPUTS = ["org", "role:owner", "role:editor", "role:viewer", "user"] as const;
export type MemoryScopeInput = (typeof MEMORY_SCOPE_INPUTS)[number];
export const MEMORY_BODY_MAX = 600;
export interface MemoryNote {
  id: string; scope: string; kind: MemoryKind; title: string; body: string; source: MemorySource; evidence: string;
  pinned: boolean; status: MemoryStatus; supersededBy: string | null; expiresAt: string | null;
  authorId: string; authorKind: "user" | "agent" | "token"; rev: number; createdAt: string; updatedAt: string;
}
export const memoryInputSchema = z.strictObject({
  scope: z.enum(MEMORY_SCOPE_INPUTS).default("user"),
  kind: z.enum(MEMORY_KINDS).default("fact"),
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(MEMORY_BODY_MAX),
  evidence: z.string().max(400).optional(),
  pinned: z.boolean().optional(),
  expiresAt: z.string().max(40).nullable().optional(),
  /** Only the agent sets this; humans always write `stated`. */
  source: z.enum(["stated", "inferred"]).optional(),
});
export const memoryPatchSchema = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
  body: z.string().trim().min(1).max(MEMORY_BODY_MAX).optional(),
  pinned: z.boolean().optional(),
  expiresAt: z.string().max(40).nullable().optional(),
  _rev: z.number().int().min(1),
});
export interface MemoryIndex { notes: Pick<MemoryNote, "id" | "scope" | "kind" | "title" | "pinned">[]; more: number; tokens: number; text?: string }

/* ---------------- knowledge index ---------------- */
export const KB_SOURCES = ["memory", "np", "page", "blog", "sector", "docs", "chat", "code"] as const;
export type KbSource = (typeof KB_SOURCES)[number];
export const kbSearchSchema = z.strictObject({
  query: z.string().trim().min(1).max(500),
  sources: z.array(z.enum(KB_SOURCES)).min(1).max(KB_SOURCES.length).optional(),
  k: z.number().int().min(1).max(20).optional(),
});
export const kbContextSchema = z.strictObject({
  query: z.string().trim().min(1).max(4000),
  /** Current page or agent target, e.g. `@page:home#hero`; matching chunks get a small boost. */
  focus: z.string().max(200).optional(),
  /** Tags the user pinned with the @ menu; they skip ranking but never permissions. */
  pinned: z.array(z.string().max(200)).max(8).optional(),
  budgetTokens: z.number().int().min(200).max(4000).optional(),
});
export interface KbHit {
  tag: string; source: KbSource; sourceId: string; title: string; text: string; author: string | null;
  untrusted: boolean; score: number; tokens: number;
}
export interface KbContext { hits: KbHit[]; tokens: number; mode: "keyword" | "hybrid"; tainted: boolean }
export interface KbStatus {
  enabled: boolean; mode: "keyword" | "hybrid"; vectorsBound: boolean; model: string; dims: number;
  chunks: Partial<Record<KbSource, number>>; vectorized: number; queued: number; lastRunAt: string | null;
  neuronsToday: number; queriedDimsMonth: number;
}

/* ---------------- Next Pass ---------------- */
export const NP_KINDS = ["friction", "bug", "idea", "upgrade"] as const;
export type NpKind = (typeof NP_KINDS)[number];
export const NP_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type NpSeverity = (typeof NP_SEVERITIES)[number];
export const NP_STATUSES = ["new", "triaged", "accepted", "in_brief", "shipped", "declined", "duplicate"] as const;
export type NpStatus = (typeof NP_STATUSES)[number];
export const NP_ORIGINS = ["human", "in-app-agent", "external-agent", "external-paste", "sentinel"] as const;
export type NpOrigin = (typeof NP_ORIGINS)[number];
export const npEvidenceSchema = z.strictObject({
  route: z.string().max(300).optional(),
  viewport: z.string().max(40).optional(),
  theme: z.string().max(60).optional(),
  appVersion: z.string().max(40).optional(),
  consoleErrors: z.array(z.string().max(500)).max(20).optional(),
  screenshotMediaKey: z.string().max(200).optional(),
  sessionId: z.string().max(64).optional(),
  packetId: z.string().max(64).optional(),
  note: z.string().max(1000).optional(),
});
export type NpEvidence = z.infer<typeof npEvidenceSchema>;
export interface NpItem {
  id: string; kind: NpKind; title: string; body: string; area: string; severity: NpSeverity; status: NpStatus;
  rank: number; targetVersion: string; votes: number; voted: boolean; evidence: NpEvidence; proposedFix: string;
  origin: NpOrigin; untrusted: boolean; duplicateOf: string | null; authorId: string; authorName: string;
  commentCount: number; rev: number; createdAt: string; updatedAt: string;
}
export interface NpComment { id: string; itemId: string; authorId: string; authorName: string; body: string; private: boolean; createdAt: string; untrusted?: boolean }
export const npSubmitSchema = z.strictObject({
  kind: z.enum(NP_KINDS).default("friction"),
  title: z.string().trim().min(3).max(140),
  body: z.string().trim().max(4000).default(""),
  area: z.string().trim().max(80).default(""),
  severity: z.enum(NP_SEVERITIES).default("medium"),
  proposedFix: z.string().trim().max(8000).default(""),
  evidence: npEvidenceSchema.default({}),
  origin: z.enum(["human", "in-app-agent", "external-paste"]).optional(),
});
export const npPatchSchema = z.strictObject({
  status: z.enum(NP_STATUSES).optional(),
  severity: z.enum(NP_SEVERITIES).optional(),
  area: z.string().trim().max(80).optional(),
  kind: z.enum(NP_KINDS).optional(),
  targetVersion: z.string().regex(/^(\d+\.\d+\.\d+)?$/).optional(),
  duplicateOf: z.string().regex(/^NP-\d{4,}$/).nullable().optional(),
  title: z.string().trim().min(3).max(140).optional(),
  body: z.string().trim().max(4000).optional(),
  proposedFix: z.string().trim().max(8000).optional(),
  _rev: z.number().int().min(1),
});
export const npRankSchema = z.strictObject({ beforeId: z.string().max(16).nullable().optional(), afterId: z.string().max(16).nullable().optional() });
export const npCommentSchema = z.strictObject({ body: z.string().trim().min(1).max(4000), private: z.boolean().optional() });
export const npPlanSchema = z.strictObject({ body: z.string().max(60_000), _rev: z.number().int().min(0) });
export const npPlanProposalSchema = z.strictObject({ body: z.string().max(60_000), summary: z.string().max(400) });
export interface NpPlan { targetVersion: string; body: string; rev: number; updatedBy: string; updatedAt: string; proposal: { body: string; summary: string; by: string; at: string } | null }
export const npBriefCreateSchema = z.strictObject({ targetVersion: z.string().regex(/^\d+\.\d+\.\d+$/), commitToRepo: z.boolean().optional() });
export interface NpBrief { id: string; targetVersion: string; itemIds: string[]; body: string; status: "draft" | "exported"; createdBy: string; createdAt: string; exportedAt: string | null; committedPath: string | null }
export interface NpBoard { items: NpItem[]; canReview: boolean; canMaintain: boolean; targetVersions: string[] }

/* ---------------- connection modes and direct upgrade ---------------- */
export const CONNECTION_MODES = ["standalone", "cli", "github"] as const;
export type ConnectionMode = (typeof CONNECTION_MODES)[number];
export const DIRECT_UPGRADE_STEPS = [
  "check", "fetch_manifest", "verify_sig", "fetch_file", "guard_custom", "backup", "assets_session", "assets_bucket",
  "upload_version", "probe", "awaiting_promote", "promote", "verify_live", "done", "failed", "rolled_back",
] as const;
export type DirectUpgradeStep = (typeof DIRECT_UPGRADE_STEPS)[number];
export interface DirectUpgradeJob {
  id: string; fromVersion: string; targetVersion: string; step: DirectUpgradeStep; progress: { done: number; total: number };
  message: string; versionId: string | null; previewUrl: string | null; failedStep: string | null; startedAt: string; updatedAt: string;
}
export const directUpgradeStartSchema = z.strictObject({ targetVersion: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/) });
export const directUpgradeStepSchema = z.strictObject({ jobId: z.string().max(64), promote: z.boolean().optional() });

export interface ApiRoutes {
  "POST /api/auth/reauth": { body: z.infer<typeof reauthSchema>; res: { reauthAt: string } };
  "GET /api/settings/users/:id/caps": { res: UserCapsInfo };
  "PUT /api/settings/users/:id/caps": { body: z.infer<typeof userCapsSchema>; res: UserCapsInfo };
  "GET /api/me/caps": { res: { role: Role; caps: UserCap[] } };
  "GET /api/me/tokens": { res: ApiTokenInfo[] };
  "POST /api/me/tokens": { body: z.infer<typeof personalTokenCreateSchema>; res: ApiTokenCreated };
  "DELETE /api/me/tokens/:id": { res: { deleted: true } };

  "GET /api/memory": { res: { notes: MemoryNote[]; proposals: MemoryNote[]; canCurate: boolean } };
  "GET /api/memory/index": { res: MemoryIndex };
  "POST /api/memory": { body: z.input<typeof memoryInputSchema>; res: MemoryNote };
  "PATCH /api/memory/:id": { body: z.infer<typeof memoryPatchSchema>; res: MemoryNote };
  "POST /api/memory/:id/approve": { res: MemoryNote };
  "DELETE /api/memory/:id": { res: { deleted: true } };

  "POST /api/kb/search": { body: z.input<typeof kbSearchSchema>; res: { hits: KbHit[]; mode: "keyword" | "hybrid" } };
  "POST /api/kb/context": { body: z.input<typeof kbContextSchema>; res: KbContext };
  "GET /api/kb/status": { res: KbStatus };
  "POST /api/kb/rebuild": { res: { queued: number } };
  "POST /api/kb/drain": { res: { processed: number; remaining: number } };
  "PUT /api/kb/settings": { body: { vectors?: boolean; leadForms?: boolean }; res: KbStatus };

  "GET /api/next-pass/board": { res: NpBoard };
  "GET /api/next-pass/items/:id": { res: { item: NpItem; comments: NpComment[] } };
  "POST /api/next-pass/items": { body: z.input<typeof npSubmitSchema>; res: { item: NpItem; similar: Pick<NpItem, "id" | "title" | "status">[] } };
  "PATCH /api/next-pass/items/:id": { body: z.infer<typeof npPatchSchema>; res: NpItem };
  "POST /api/next-pass/items/:id/rank": { body: z.infer<typeof npRankSchema>; res: NpItem };
  "POST /api/next-pass/items/:id/vote": { res: NpItem };
  "POST /api/next-pass/items/:id/comments": { body: z.infer<typeof npCommentSchema>; res: NpComment };
  "POST /api/next-pass/evidence": { res: { key: string } };
  "POST /api/next-pass/similar": { body: { title: string; body?: string }; res: Pick<NpItem, "id" | "title" | "status">[] };
  "GET /api/next-pass/plans/:version": { res: NpPlan };
  "PUT /api/next-pass/plans/:version": { body: z.infer<typeof npPlanSchema>; res: NpPlan };
  "POST /api/next-pass/plans/:version/proposal": { body: z.infer<typeof npPlanProposalSchema>; res: NpPlan };
  "POST /api/next-pass/plans/:version/proposal/:decision": { res: NpPlan };
  "GET /api/next-pass/briefs": { res: NpBrief[] };
  "POST /api/next-pass/briefs": { body: z.infer<typeof npBriefCreateSchema>; res: NpBrief };
  "POST /api/next-pass/items/:id/ship": { res: NpItem };

  "GET /api/versions/connection": { res: { mode: ConnectionMode; experimentalDirect: boolean; cfConfigured: boolean; siteOwnedHash: string; customCode: boolean | null } };
  "PUT /api/versions/connection": { body: { mode: ConnectionMode; experimentalDirect?: boolean }; res: { mode: ConnectionMode } };
  "POST /api/versions/upgrade/direct": { body: z.infer<typeof directUpgradeStartSchema>; res: DirectUpgradeJob };
  "POST /api/versions/upgrade/step": { body: z.infer<typeof directUpgradeStepSchema>; res: DirectUpgradeJob };
  "GET /api/versions/upgrade/direct/:id": { res: DirectUpgradeJob };
}
