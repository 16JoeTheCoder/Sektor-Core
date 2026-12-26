/** Built-in slash playbooks, seeded by bootstrap. */
import type { D1PreparedStatement } from "@cloudflare/workers-types";
import { SLASH_PLAYBOOK_SEEDS, type OperatorMode } from "@sektor/core";

/** The nine built-in slash playbooks. */
const SEED_PLAYBOOKS: Record<(typeof SLASH_PLAYBOOK_SEEDS)[number], { title: string; description: string; prompt: string; mode: OperatorMode }> = {
  "translate-id": { title: "Translate to Indonesian", description: "Fill every missing Indonesian translation on the target page.", mode: "plan", prompt: "Make sure Indonesian (id) is enabled in languages. Then read @target (or the home page) and write natural Indonesian for every visible text field that lacks it, as {\"$i18n\":{\"id\":\"…\"}} values. Keep brand names. Verify the page at the end." },
  "seo-audit": { title: "SEO audit and fix", description: "Audit every page, then fix titles, descriptions and site settings.", mode: "plan", prompt: "Run seo audit. If the title template, organization or sitemap is unset, include seo autoconfig. For every page issue, propose the exact new title (30-60 characters) and description (70-158 characters) with seo fix or pages set_seo. Do not publish." },
  "new-promo": { title: "New promo", description: "Create a dated promo banner and a matching CTA section.", mode: "auto", prompt: "Install promo-banners if missing. Create a promo record with a message, link, start and end date from my request, then add a cta-banner section to @target (or home) that matches it." },
  "build-sector": { title: "Build a Sector", description: "Design and create a custom Sector with fields and seed records.", mode: "plan", prompt: "Design a custom Sector for what I describe: a slug, a name, 4-10 typed fields and 3 realistic seed records. Propose it as a plan, then create it with sectors create_custom." },
  "restock-check": { title: "Restock check", description: "List low stock and propose restock quantities.", mode: "plan", prompt: "List low and zero stock with stock low. For each SKU propose a restock quantity that brings it to three times its threshold, and explain the total." },
  "write-post": { title: "Write a blog post", description: "Draft a full post with title, excerpt, tags and SEO.", mode: "auto", prompt: "Read site_config facts for tone and product names, then write the post I describe in Markdown (500-900 words, H2 sections, one concrete example). Create it with blog create as a draft with title, slug, excerpt, tags and seo {title, description}. Do not publish." },
  "new-page": { title: "New page", description: "Create a page from the section library and set its SEO.", mode: "plan", prompt: "Read sections types, then create the page I describe with pages create: 4-7 sections that fit, real copy from site facts, and seo title and description. Verify it. Do not publish." },
  "new-product": { title: "New product", description: "Add products to the catalogue, with stock if tracked.", mode: "auto", prompt: "Install product-catalogue if missing. For each product I describe, create a record with sectors create_record (name, price, description, sku). If stock-manager is installed, set its starting stock." },
  "launch-check": { title: "Launch check", description: "Verify the site, SEO, redirects and alerts before going live.", mode: "plan", prompt: "Run ops verify for the site, seo audit, ops alerts and ops redirects. Report blockers first, then a short fix plan with the exact tool call for each fix." },
};

/** Upserts for the built-in playbooks; bootstrap runs them, never a GET. */
export function playbookSeedStatements(env: Env, at: string): D1PreparedStatement[] {
  return (Object.entries(SEED_PLAYBOOKS).map(([command, entry]) =>
    env.DB.prepare("INSERT INTO sektor_playbooks (id, command, title, description, prompt, mode, built_in, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7) ON CONFLICT(id) DO UPDATE SET title = excluded.title, description = excluded.description, prompt = excluded.prompt, mode = excluded.mode")
      .bind(`pb_${command}`, command, entry.title, entry.description, entry.prompt, entry.mode, at)));
}

/** FNV-1a of the seed text, so a deploy that edits a playbook re-seeds once. */
export function playbookSeedHash(): string {
  const text = JSON.stringify(SEED_PLAYBOOKS);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16);
}

