import { DEFAULT_THEME, evaluatePage } from "@sektor/core";
import { findSchema, pass, readSchema, warn } from "../cli";

/** Checks the file's structure, then scores each page as the publishing gate would. */
export function validateManifest(path?: string): number {
  const file = findSchema(path);
  const manifest = readSchema(file);
  pass(`${file}: ${manifest.sections.length} sections, ${manifest.pages.length} pages, ${manifest.facts.length} facts.`);
  const facts = Object.fromEntries(manifest.facts.map((fact) => [fact.key, fact.value]));
  const knownPaths = ["/", "/blog", ...manifest.pages.map((page) => `/${page.slug}`)];
  let blocked = 0;
  for (const page of manifest.pages) {
    const report = evaluatePage({ title: page.title, seo: page.seo, sections: page.sections, schemas: manifest.sections, facts, theme: DEFAULT_THEME, knownPaths });
    if (!report.passed) blocked++;
    (report.passed ? pass : warn)(`${page.slug}: launch score ${report.score}${report.passed ? "" : ", cannot be published yet"}`);
    for (const check of report.checks) if (check.status !== "pass") warn(`  ${check.label}: ${check.detail}${check.path ? ` (${check.path})` : ""}`);
  }
  return blocked ? 1 : 0;
}
