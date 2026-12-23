import type { ModuleManifest } from "@sektor/core";

const words = (slug: string) => { const text = slug.replace(/[-_]+/g, " ").trim(); return text.charAt(0).toUpperCase() + text.slice(1); };

/** Turns an audit entry into a plain sentence. Record, media, user and token ids are never shown. */
export function describeActivity(action: string, target: string, modules: ModuleManifest[]): string {
  const [kind = "", rest = ""] = target.split(/:(.*)/s);
  const slug = rest.split("/")[0] ?? "";
  const name = words(slug);
  const module = modules.find((item) => item.slug === slug)?.label ?? name;
  const known: Record<string, string> = {
    "page.create": `Created the ${name} page`, "page.save": `Edited the ${name} page`, "page.delete": `Deleted the ${name} page`, "page.publish": `Published the ${name} page`, "page.restore": `Restored an earlier ${name} page`,
    "post.create": `Started the post "${name}"`, "post.save": `Edited the post "${name}"`, "post.delete": `Deleted the post "${name}"`, "post.publish": `Published the post "${name}"`, "post.unpublish": `Unpublished the post "${name}"`,
    "record.create": `Added an entry to ${module}`, "record.save": `Edited an entry in ${module}`, "record.delete": `Deleted an entry from ${module}`,
    "module.create": `Registered the ${module} module`, "module.update": `Changed the ${module} module`, "module.delete": `Deleted the ${module} module`, "module.reorder": "Reordered the sidebar",
    "media.upload": "Uploaded a media file", "media.update": "Edited a media file", "media.delete": "Deleted a media file",
    "branch.create": `Created the branch "${name}"`, "branch.merge": `Merged the branch "${name}"`, "branch.discard": `Discarded the branch "${name}"`,
    "facts.update": "Updated the facts", "theme.update": "Updated the theme", "schema.sync": "Synced the site schema",
    "sentinel.resolve": "Marked a fault as fixed", "sentinel.purge": "Purged junk requests", "sentinel.update": "Changed the noise filter",
    "token.create": "Created an agent token", "token.revoke": "Revoked an agent token",
    "user.create": "Added a user", "user.delete": "Removed a user", "user.password": "Reset a user's password",
    site_brief: "Read the site brief", cms_read: "Read content with an agent tool", cms_patch: "Patched content with an agent tool", cms_verify: "Ran the launch checks", cms_memory: "Used agent memory",
  };
  const place = kind === "page" ? `the ${name} page` : kind === "blog" ? `the post "${name}"` : kind === "module" ? module : kind === "theme" ? "the theme" : kind === "facts" ? "the facts" : "";
  if (action === "snapshot.rollback") return place ? `Rolled back an agent edit to ${place}` : "Rolled back an agent edit";
  const sentence = known[action];
  if (sentence) return sentence;
  // Agent edits carry their own label instead of an action code.
  const label = /^[a-z]+\.[a-z_]+$/.test(action) ? words(action.replace(".", " ")) : action;
  return place ? `${label}, on ${place}` : label;
}
