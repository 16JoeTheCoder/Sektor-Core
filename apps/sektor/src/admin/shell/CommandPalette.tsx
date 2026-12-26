import type { BlogPost, PageSummary } from "@sektor/core";
import {
  Bot,
  CornerDownLeft,
  FileText,
  History,
  Newspaper,
  Palette,
  PenLine,
  Plus,
  Search,
  Settings,
  Store,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../lib/api";
import { useAdmin } from "../lib/context";
import { NamedIcon } from "../ui/icons";
import { cx } from "../ui/kit";

interface Command {
  id: string;
  label: string;
  group: string;
  href: string;
  icon?: LucideIcon;
  iconName?: string;
  keywords?: string;
  ownerOnly?: boolean;
  editOnly?: boolean;
}

const ACTIONS: Command[] = [
  { id: "store", label: "Sectors Store", group: "Core", href: "/admin/store", icon: Store, keywords: "plugins modules install catalog" },
  { id: "new-page", label: "New page", group: "Actions", href: "/admin/pages?new=1", icon: Plus, editOnly: true },
  { id: "write-post", label: "Write post", group: "Actions", href: "/admin/blog?new=1", icon: PenLine, keywords: "blog article", editOnly: true },
  { id: "upload", label: "Upload media", group: "Actions", href: "/admin/media?upload=1", icon: Upload, keywords: "image file", editOnly: true },
  { id: "playground", label: "Run an agent tool", group: "Actions", href: "/admin/agent/mcp", icon: Bot, keywords: "mcp playground" },
  { id: "appearance", label: "Admin appearance & themes", group: "Settings", href: "/admin/settings/appearance", icon: Palette, keywords: "theme dark light slate obsidian cobalt vellum paper" },
  { id: "versions", label: "Versions, backups & updates", group: "Settings", href: "/admin/settings/versions", icon: History, keywords: "upgrade revert r2 backup github", ownerOnly: true },
  { id: "facts", label: "Edit site facts", group: "Settings", href: "/admin/settings/facts", icon: Settings, keywords: "canonical variables" },
  { id: "theme", label: "Edit public site theme", group: "Settings", href: "/admin/settings/theme", icon: Settings, keywords: "color contrast apca font" },
  { id: "users", label: "Manage users", group: "Settings", href: "/admin/settings/users", icon: Settings, keywords: "roles password", ownerOnly: true },
  { id: "tokens", label: "Connect an agent", group: "Settings", href: "/admin/agent/mcp", icon: Settings, keywords: "token bearer claude codex", ownerOnly: true },
  { id: "branches", label: "Review branches", group: "Settings", href: "/admin/agent/history/branches", icon: Settings, keywords: "merge diff" },
];

/** Every typed word has to appear; matches at the start of the label rank first. */
function rank(command: Command, words: string[]): number {
  const label = command.label.toLowerCase();
  const text = `${label} ${command.group} ${command.keywords ?? ""}`.toLowerCase();
  let score = 0;
  for (const word of words) {
    if (!text.includes(word)) return -1;
    score += label.startsWith(word) ? 3 : label.includes(word) ? 2 : 1;
  }
  return score;
}

export function CommandPalette({ onClose, onGo }: { onClose: () => void; onGo: (href: string) => void }) {
  const { modules, sectors, canEdit, isOwner } = useAdmin();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [pages, setPages] = useState<PageSummary[]>([]);
  const [posts, setPosts] = useState<BlogPost[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const listId = useId();

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
    api("GET /api/pages").then(setPages, () => setPages([]));
    api("GET /api/blog").then(setPosts, () => setPosts([]));
  }, []);

  const results = useMemo(() => {
    const sectorCommands: Command[] = sectors.map((sector) => ({
      id: `sector-${sector.slug}`,
      label: sector.installed && !sector.installedState?.archived ? `${sector.name} (Installed)` : `${sector.name} (Store)`,
      group: "Sectors",
      iconName: sector.icon,
      href: sector.installed && !sector.installedState?.archived ? `/admin/sector/${sector.slug}` : `/admin/store/${sector.slug}`,
      keywords: `${sector.slug} ${sector.category} ${sector.tags.join(" ")}`,
    }));

    const all: Command[] = [
      ...modules
        .filter((module) => module.enabled && module.builtIn)
        .map(
          (module): Command => ({
            id: `module-${module.slug}`,
            label: module.label,
            group: "Core",
            iconName: module.icon,
            href: module.slug === "dashboard" ? "/admin" : `/admin/${module.slug}`,
          }),
        ),
      ...ACTIONS.filter((action) => (!action.ownerOnly || isOwner) && (!action.editOnly || canEdit)),
      ...sectorCommands,
      ...pages.map((page): Command => ({ id: `page-${page.slug}`, label: page.title, group: "Pages", icon: FileText, href: `/admin/pages/${page.slug}`, keywords: page.slug })),
      ...posts.map((post): Command => ({ id: `post-${post.slug}`, label: post.title, group: "Posts", icon: Newspaper, href: `/admin/blog/${post.slug}`, keywords: post.slug })),
    ];

    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return all;
    const scored = all.map((command) => ({ command, score: rank(command, words) })).filter((entry) => entry.score >= 0);
    const best = new Map<string, number>();
    for (const { command, score } of scored) best.set(command.group, Math.max(best.get(command.group) ?? 0, score));
    return scored
      .sort((a, b) => (best.get(b.command.group) ?? 0) - (best.get(a.command.group) ?? 0) || a.command.group.localeCompare(b.command.group) || b.score - a.score)
      .map((entry) => entry.command);
  }, [modules, sectors, pages, posts, query, canEdit, isOwner]);

  const at = Math.min(cursor, Math.max(0, results.length - 1));
  useEffect(() => {
    document.getElementById(`${listId}-${at}`)?.scrollIntoView({ block: "nearest" });
  }, [at, listId]);

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor(results.length ? (at + 1) % results.length : 0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor(results.length ? (at - 1 + results.length) % results.length : 0);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const pick = results[at];
      if (pick) onGo(pick.href);
    }
  };

  return (
    <dialog
      ref={dialog}
      data-testid="command-palette"
      aria-label="Search or jump to"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{ boxShadow: "var(--adm-shadow-pop)" }}
      className="anim-rise mx-auto mt-[12dvh] mb-auto w-[min(38rem,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-xl border border-edge bg-card p-0 text-ink"
    >
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search size={18} className="shrink-0 text-dim" aria-hidden />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={results.length ? `${listId}-${at}` : undefined}
          aria-label="Search or jump to"
          placeholder="Search pages, Sectors, settings, themes..."
          value={query}
          onKeyDown={onKey}
          onChange={(event) => {
            setQuery(event.target.value);
            setCursor(0);
          }}
          className="h-13 w-full min-w-0 bg-transparent text-base outline-none placeholder:text-dim"
        />
        <kbd className="num rounded border border-line px-1.5 text-2xs text-dim">Esc</kbd>
      </div>
      <div id={listId} role="listbox" aria-label="Results" className="max-h-[min(26rem,60dvh)] overflow-y-auto p-2">
        {results.length === 0 && <p className="px-3 py-8 text-center text-soft">Nothing matches &quot;{query}&quot;.</p>}
        {results.map((command, i) => {
          const heading = results[i - 1]?.group !== command.group;
          const Icon = command.icon;
          return (
            <div key={command.id} role="presentation">
              {heading && (
                <p role="presentation" className="px-3 pt-3 pb-1 text-2xs font-medium text-dim first:pt-1">
                  {command.group}
                </p>
              )}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                onMouseMove={() => {
                  if (i !== at) setCursor(i);
                }}
                onClick={() => onGo(command.href)}
                className={cx(
                  "flex h-10 cursor-pointer items-center gap-3 rounded-lg px-3 text-[0.8125rem]",
                  i === at ? "adm-nav-active" : "text-soft",
                )}
              >
                {Icon ? (
                  <Icon size={17} strokeWidth={1.75} className="shrink-0 text-dim" aria-hidden />
                ) : (
                  <NamedIcon name={command.iconName ?? "Box"} className="shrink-0 text-dim" />
                )}
                <span className="min-w-0 flex-1 truncate">{command.label}</span>
                {i === at && <CornerDownLeft size={14} className="text-dim" aria-hidden />}
              </div>
            </div>
          );
        })}
      </div>
    </dialog>
  );
}
