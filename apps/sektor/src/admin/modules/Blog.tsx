import type { BlogPost } from "@sektor/core";
import { Newspaper, Plus, Trash2 } from "lucide-react";
import { lazy, Suspense, useId, useState, type FormEvent } from "react";
import { api, errorMessage } from "../lib/api";
import { useAdmin } from "../lib/context";
import { confirmDialog, toast } from "../lib/dialog";
import { plural, slugify, timeAgo } from "../lib/format";
import { Link, navigate, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { Button, Empty, ErrorState, Field, IconButton, Modal, PageHeader, Ring, SearchInput, Segmented, SkeletonGrid, StatusBadge } from "../ui/kit";

const Editor = lazy(() => import("./blog/Editor"));

function NewPost({ posts, onClose }: { posts: BlogPost[]; onClose: () => void }) {
  const { me } = useAdmin();
  const ids = { title: useId(), slug: useId() };
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slug = slugify(title);
  const taken = posts.some((post) => post.slug === slug);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const post = await api("POST /api/blog", { body: { slug, title: title.trim(), excerpt: "", body: "", cover: null, tags: [], author: me.name, seo: { title: title.trim(), description: "" } } });
      void navigate(`/admin/blog/${post.slug}`, { force: true });
    } catch (cause) { setError(errorMessage(cause)); setBusy(false); }
  };
  return (
    <Modal title="New post" onClose={onClose} width="28rem" footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="new-post" variant="primary" busy={busy} disabled={!slug || taken}>Start writing</Button></>}>
      <form id="new-post" className="grid gap-4" onSubmit={(event) => void submit(event)}>
        <Field label="Title" id={ids.title} error={taken ? "Another post already uses this address." : error} hint={slug ? `/blog/${slug}` : "You can change it later."}><input id={ids.title} name="title" className="input" autoFocus required maxLength={160} value={title} onChange={(event) => setTitle(event.target.value)} /></Field>
      </form>
    </Modal>
  );
}

/** Posts without a cover show the shape of their text: headings, paragraphs and lists. */
function Outline({ body }: { body: string }) {
  const lines: { y: number; width: number; heading: boolean }[] = [];
  let y = 16;
  for (const block of body.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean)) {
    const heading = block.startsWith("#");
    const rows = heading ? 1 : Math.min(4, Math.max(1, Math.ceil(block.length / 95)));
    for (let row = 0; row < rows; row += 1) { lines.push({ y, width: heading ? Math.min(150, 40 + block.length * 3) : row === rows - 1 ? 60 + (block.length % 95) * 2 : 250 + ((block.length * (row + 3)) % 34), heading }); y += heading ? 13 : 8; }
    y += 7;
    if (y > 140) break;
  }
  return <svg viewBox="0 0 320 130" preserveAspectRatio="xMinYMin slice" className="block h-40 w-full border-b border-line bg-well" aria-hidden>{lines.map((line) => <rect key={line.y} x="16" y={line.y} width={line.width} height={line.heading ? 6 : 3} rx="1.5" fill={line.heading ? "#8fb4ee" : "#2c3f68"} />)}</svg>;
}

function PostList() {
  const { canEdit } = useAdmin();
  const route = useRoute();
  const posts = useApi("GET /api/blog");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "published" | "draft">("all");
  const list = posts.data ?? [];
  const shown = list.filter((post) => (filter === "all" || post.status === filter) && `${post.title} ${post.excerpt} ${post.tags.join(" ")}`.toLowerCase().includes(query.trim().toLowerCase()));
  const remove = async (post: BlogPost) => {
    if (!(await confirmDialog({ title: `Delete "${post.title}"?`, body: "The post is removed for good.", confirmLabel: "Delete post", tone: "danger" }))) return;
    try { await api("DELETE /api/blog/:slug", { params: { slug: post.slug } }); posts.set((items) => items?.filter((item) => item.slug !== post.slug)); toast("Post deleted."); } catch (error) { toast(errorMessage(error), "warn"); }
  };
  return (
    <>
      <PageHeader title="Blog" detail={posts.data && plural(list.length, "post")}><Button variant="primary" icon={Plus} disabled={!canEdit} onClick={() => void navigate("/admin/blog?new=1")}>Write post</Button></PageHeader>
      <div className="mb-5 flex flex-wrap gap-2"><SearchInput value={query} onChange={setQuery} label="Search posts" className="w-full sm:w-72" /><Segmented label="Status" value={filter} onChange={setFilter} options={[{ value: "all", label: "All" }, { value: "published", label: "Live" }, { value: "draft", label: "Drafts" }]} /></div>
      {posts.error && !posts.data ? <ErrorState message={posts.error.message} onRetry={() => void posts.reload()} /> : !posts.data ? <SkeletonGrid className="h-72" /> : shown.length === 0 ? <Empty icon={Newspaper} title={list.length === 0 ? "No posts yet" : "No posts match"} body={list.length === 0 ? "Write the first one. It stays a draft until you publish it." : "Try another search or status."} /> : (
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((post) => (
            <li key={post.slug} data-testid={`post-card-${post.slug}`} className="card card-link relative flex flex-col overflow-hidden">
              {post.cover?.url ? <img src={post.cover.url} alt="" loading="lazy" className="checker h-40 w-full border-b border-line object-cover" style={{ objectPosition: `${(post.cover.focalX ?? 0.5) * 100}% ${(post.cover.focalY ?? 0.5) * 100}%` }} />
                : <Outline body={post.body} />}
              <div className="flex flex-1 items-start gap-3 p-4">
                <div className="flex min-w-0 flex-1 flex-col self-stretch"><h2 className="line-clamp-2 text-[0.9375rem] leading-5 font-semibold"><Link href={`/admin/blog/${post.slug}`} className="after:absolute after:inset-0">{post.title}</Link></h2><p className="mt-1 line-clamp-2 text-[0.8125rem] text-soft">{post.excerpt || "No summary yet."}</p>
                  <p className="mt-auto flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-3 text-xs text-soft"><StatusBadge status={post.status} /><span className="num">{post.readingMinutes} min</span><span className="text-dim">{timeAgo(post.updatedAt)}</span></p></div>
                <div className="flex flex-col items-center gap-1"><Ring value={post.seoScore} label={`SEO score ${post.seoScore} of 100`} />{canEdit && <IconButton label={`Delete ${post.title}`} icon={Trash2} className="relative z-1" onClick={() => void remove(post)} />}</div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {route.query.get("new") === "1" && posts.data && <NewPost posts={list} onClose={() => void navigate("/admin/blog", { replace: true })} />}
    </>
  );
}

export default function Blog() {
  const { segments } = useRoute();
  const slug = segments[1];
  return slug ? <Suspense fallback={<div className="p-6"><SkeletonGrid /></div>}><Editor key={slug} slug={slug} /></Suspense> : <PostList />;
}
