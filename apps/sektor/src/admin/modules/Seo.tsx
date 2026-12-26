import type { SeoAudit, SeoConfig, SeoIssue } from "@sektor/core";
import { AlertTriangle, CheckCircle2, ExternalLink, Info, Search, Sparkles, Wand2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { toast } from "../lib/dialog";
import { AgentButton } from "../ui/AgentButton";
import { Badge, Button, cx, ErrorState, Field, PageHeader, Panel, Ring, Skeleton } from "../ui/kit";

const tone = (score: number) => (score >= 90 ? "ok" : score >= 70 ? "warn" : "bad");
const IssueIcon = ({ issue }: { issue: SeoIssue }) => issue.severity === "error" ? <AlertTriangle size={14} className="text-bad" aria-hidden /> : issue.severity === "warn" ? <AlertTriangle size={14} className="text-warn" aria-hidden /> : <Info size={14} className="text-dim" aria-hidden />;

/** SEO: one-click auto-config, site settings, structured data, robots/sitemap and per-page audits with fixes. */
export default function Seo() {
  const [config, setConfig] = useState<SeoConfig | null>(null);
  const [audit, setAudit] = useState<SeoAudit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [publish, setPublish] = useState(false);
  const load = useCallback(() => {
    Promise.all([api("GET /api/seo/config"), api("GET /api/seo/audit")]).then(([c, a]) => { setConfig(c); setAudit(a); setError(null); }, (e: unknown) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);
  const run = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await work(); toast(done, "ok"); load(); } catch (e) { toast(errorMessage(e), "warn"); } finally { setBusy(null); }
  };
  if (error && !config) return <ErrorState message={error} onRetry={load} />;
  if (!config || !audit) return <Skeleton className="h-96" />;
  const patch = (change: Partial<SeoConfig>) => setConfig({ ...config, ...change });
  const fixable = audit.pages.reduce((n, p) => n + p.issues.filter((i) => i.fix).length, 0);

  return (
    <div className="grid gap-5" data-testid="seo-page">
      <PageHeader title="SEO" detail={<span className="text-sm text-soft">Search titles, share cards, structured data, robots and sitemap for the whole site.</span>}>
        <AgentButton source="settings" label="SEO" targetRef="@settings:seo" focus={{ kind: "settings", slug: "seo" }} prompt="Run the SEO audit, fix every issue you can, write better descriptions where mine are weak, and show me the plan first." testId="seo-agent">Fix with Agent</AgentButton>
      </PageHeader>

      <section className="card grid gap-5 p-5 lg:grid-cols-[auto_1fr_auto] lg:items-center" data-testid="seo-summary">
        <Ring value={audit.score} size={96} stroke={8} label="SEO score" color={`var(--adm-${tone(audit.score) === "ok" ? "success" : tone(audit.score) === "warn" ? "warning" : "danger"})`}><span className="num text-2xl font-semibold">{audit.score}</span></Ring>
        <div className="grid gap-1.5">
          <p className="text-base font-semibold text-ink">{audit.score >= 90 ? "In good shape" : `${fixable} fix${fixable === 1 ? "" : "es"} ready to apply`}</p>
          <p className="text-sm text-soft">Auto-configure sets the title template, default description, organization data and sitemap from your site facts, then writes missing or weak search titles and descriptions into page drafts.</p>
          {config.autoConfiguredAt && <p className="num text-xs text-dim">Last auto-configured {new Date(config.autoConfiguredAt).toLocaleString()}</p>}
        </div>
        <div className="grid gap-2 justify-items-start lg:justify-items-end">
          <Button variant="primary" icon={Wand2} busy={busy === "auto"} testId="seo-autoconfig" onClick={() => void run("auto", () => api("POST /api/seo/autoconfig", { body: { publish } }), publish ? "SEO configured and pages published." : "SEO configured. Fixes are in page drafts.")}>Auto-configure</Button>
          <label className="flex items-center gap-2 text-xs text-soft"><input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} /> Publish fixed pages too</label>
        </div>
      </section>

      {audit.site.length > 0 && (
        <Panel title="Site checks">
          <ul className="grid gap-2">{audit.site.map((issue) => <li key={issue.id} className="flex items-start gap-2 text-sm"><IssueIcon issue={issue} /><span>{issue.message}</span></li>)}</ul>
        </Panel>
      )}

      <Panel title="Pages" note={<span className="num text-xs text-dim">{audit.pages.length} pages</span>} testId="seo-audit">
        <ul className="grid gap-3">
          {audit.pages.map((page) => (
            <li key={page.slug} className="grid gap-3 rounded-[var(--adm-r)] border border-line p-3.5 md:grid-cols-[minmax(0,1fr)_auto]">
              <div className="grid min-w-0 gap-2">
                <div className="flex flex-wrap items-center gap-2"><Badge tone={tone(page.score)}>{page.score}</Badge><span className="font-semibold text-ink">{page.title}</span><a href={page.path} target="_blank" rel="noreferrer" className="num text-xs text-dim hover:text-ink">{page.path}</a></div>
                <div className="min-w-0 rounded-md bg-well p-2.5" aria-label="Search result preview">
                  <p className="truncate text-[0.95rem] text-[#8ab4f8]">{page.seoTitle || page.title}</p>
                  <p className="line-clamp-2 text-xs text-soft">{page.description || "No description yet."}</p>
                </div>
                {page.issues.length === 0 ? <p className="flex items-center gap-1.5 text-xs text-ok"><CheckCircle2 size={14} aria-hidden /> Nothing to fix.</p> : (
                  <ul className="grid gap-1.5">{page.issues.map((issue) => (
                    <li key={issue.id} className="flex flex-wrap items-start gap-2 text-xs">
                      <IssueIcon issue={issue} /><span className="min-w-0 flex-1 text-soft">{issue.message}{issue.fix && typeof issue.fix.value === "string" && <span className="mt-0.5 block text-ink">→ {issue.fix.value}</span>}</span>
                      {issue.fix && <Button size="sm" busy={busy === `${page.slug}:${issue.id}`} onClick={() => void run(`${page.slug}:${issue.id}`, () => api("POST /api/seo/fix", { body: { slug: page.slug, issueIds: [issue.id] } }), "Fixed in the draft.")}>Fix</Button>}
                    </li>
                  ))}</ul>
                )}
              </div>
              {page.issues.some((i) => i.fix) && <Button size="sm" variant="primary" icon={Sparkles} className="self-start" busy={busy === page.slug} testId={`seo-fix-${page.slug}`} onClick={() => void run(page.slug, () => api("POST /api/seo/fix", { body: { slug: page.slug, publish } }), "Page fixes applied.")}>Fix page</Button>}
            </li>
          ))}
        </ul>
      </Panel>

      <div className="grid gap-5 xl:grid-cols-2">
        <Panel title="Defaults" testId="seo-config">
          <div className="grid gap-3">
            <Field label="Title template" hint="%s is the page title, e.g. %s | Kairos"><input className="input" value={config.titleTemplate} onChange={(e) => patch({ titleTemplate: e.target.value })} /></Field>
            <Field label="Default description" hint="Used when a page has none."><textarea className="input min-h-20" value={config.defaultDescription} onChange={(e) => patch({ defaultDescription: e.target.value })} /></Field>
            <Field label="Default share image" hint="Site path or https link, 1200×630."><input className="input" value={config.defaultOgImage} onChange={(e) => patch({ defaultOgImage: e.target.value })} /></Field>
            <Field label="X / Twitter handle"><input className="input" value={config.twitterHandle} onChange={(e) => patch({ twitterHandle: e.target.value })} /></Field>
          </div>
        </Panel>
        <Panel title="Structured data, robots and sitemap">
          <div className="grid gap-3">
            <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
              <Field label="Type"><select className="input" value={config.organization.type} onChange={(e) => patch({ organization: { ...config.organization, type: e.target.value as SeoConfig["organization"]["type"] } })}>{["Organization", "LocalBusiness", "Person"].map((t) => <option key={t}>{t}</option>)}</select></Field>
              <Field label="Name"><input className="input" value={config.organization.name} onChange={(e) => patch({ organization: { ...config.organization, name: e.target.value } })} /></Field>
            </div>
            <Field label="Logo" hint="Site path or https link."><input className="input" value={config.organization.logo} onChange={(e) => patch({ organization: { ...config.organization, logo: e.target.value } })} /></Field>
            <Field label="Profiles (sameAs)" hint="https links, comma separated."><input className="input" value={config.organization.sameAs.join(", ")} onChange={(e) => patch({ organization: { ...config.organization, sameAs: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) } })} /></Field>
            <div className="grid gap-2 text-sm">
              {([["Show the site in search", config.robots.indexSite, (v: boolean) => patch({ robots: { ...config.robots, indexSite: v } })], ["Let AI crawlers read the site", config.robots.aiCrawlers === "allow", (v: boolean) => patch({ robots: { ...config.robots, aiCrawlers: v ? "allow" : "block" } })], ["Publish a sitemap", config.sitemap.enabled, (v: boolean) => patch({ sitemap: { ...config.sitemap, enabled: v } })], ["Include blog posts", config.sitemap.includeBlog, (v: boolean) => patch({ sitemap: { ...config.sitemap, includeBlog: v } })], ["Include plugin pages", config.sitemap.includePlugins, (v: boolean) => patch({ sitemap: { ...config.sitemap, includePlugins: v } })]] as const).map(([label, on, set]) => (
                <label key={label} className="flex items-center justify-between gap-3"><span>{label}</span><input type="checkbox" role="switch" className="switch" checked={on} onChange={(e) => set(e.target.checked)} /></label>
              ))}
            </div>
            <Field label="Hidden paths" hint="robots.txt Disallow, comma separated."><input className="input" value={config.robots.disallow.join(", ")} onChange={(e) => patch({ robots: { ...config.robots, disallow: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) } })} /></Field>
            <div className="flex flex-wrap gap-3 text-xs"><a className={cx("inline-flex items-center gap-1 text-accent")} href="/robots.txt" target="_blank" rel="noreferrer">robots.txt <ExternalLink size={11} aria-hidden /></a><a className="inline-flex items-center gap-1 text-accent" href="/sitemap.xml" target="_blank" rel="noreferrer">sitemap.xml <ExternalLink size={11} aria-hidden /></a></div>
          </div>
        </Panel>
      </div>
      <div className="flex justify-end"><Button variant="primary" icon={Search} busy={busy === "save"} testId="seo-save" onClick={() => void run("save", () => api("PUT /api/seo/config", { body: config }), "SEO settings saved.")}>Save settings</Button></div>
    </div>
  );
}
