import bundled from "../../../../../registry/sectors.json";

export interface PluginField { key: string; label: string; type: string; required?: boolean }
export interface Plugin {
  slug: string; name: string; tagline: string; description: string; version: string; tier: string; category: string;
  features: string[]; fields: PluginField[]; tags: string[]; publicApi: boolean; d1Footprint: string; permissions: string[];
  changelog: { version: string; notes?: string[]; date?: string }[];
}
/** The official plugins (Sectors), straight from the bundled registry. */
export const PLUGINS = bundled.sectors as unknown as Plugin[];
export const CATEGORY_LABEL: Record<string, string> = { commerce: "Commerce", operations: "Operations", "lead-gen": "Lead gen", seo: "SEO", location: "Location", content: "Content" };
export const pluginHref = (slug: string) => `/plugins/${slug}`;
