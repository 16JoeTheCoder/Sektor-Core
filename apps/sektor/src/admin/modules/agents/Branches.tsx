import type { BranchRecord, MergeConflict } from "@sektor/core";
import { ExternalLink, GitBranch, GitMerge, Plus, Trash2 } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { isRecord } from "../../../components/props";
import { api, errorMessage, isCode } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { confirmDialog, toast } from "../../lib/dialog";
import { plural, preview, slugify, timeAgo } from "../../lib/format";
import { useApi } from "../../lib/use-api";
import { Badge, Button, Empty, ErrorState, Field, Modal, Skeleton } from "../../ui/kit";
import { ChangeChips } from "../studio/Revisions";

const isConflict = (value: unknown): value is MergeConflict => isRecord(value) && typeof value.path === "string";
function Conflicts({ conflicts }: { conflicts: MergeConflict[] }) {
  return (
    <div className="grid gap-3">{conflicts.map((conflict) => (
      <section key={conflict.path} className="well min-w-0 overflow-hidden"><h3 className="num truncate border-b border-line px-3 py-2 text-xs">{conflict.path}</h3>
        <dl className="grid divide-line text-xs max-sm:divide-y sm:grid-cols-3 sm:divide-x">{([["Before both edits", conflict.base], ["Site now", conflict.ours], ["Branch", conflict.theirs]] as const).map(([label, value]) => <div key={label} className="min-w-0 p-3"><dt className="text-dim">{label}</dt><dd className="mt-1 break-words text-ink">{preview(value, 300)}</dd></div>)}</dl></section>
    ))}</div>
  );
}

function Create({ onClose, onCreated }: { onClose: () => void; onCreated: () => void }) {
  const id = useId();
  const pages = useApi("GET /api/pages");
  const [label, setLabel] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try { await api("POST /api/agents/branches", { body: { slug: slugify(label), label: label.trim(), pages: chosen } }); toast("Branch created."); onCreated(); } catch (cause) { setError(errorMessage(cause)); setBusy(false); }
  };
  return (
    <Modal title="Create a branch" onClose={onClose} width="30rem" footer={<><Button onClick={onClose}>Cancel</Button><Button type="submit" form="new-branch" variant="primary" busy={busy} disabled={!slugify(label) || chosen.length === 0}>Create branch</Button></>}>
      <form id="new-branch" className="grid gap-5" onSubmit={(event) => void submit(event)}>
        <Field label="Name" id={id} error={error} hint={slugify(label) || undefined}><input id={id} name="branch-name" className="input" autoFocus required maxLength={60} placeholder="Spring relaunch" value={label} onChange={(event) => setLabel(event.target.value)} /></Field>
        <fieldset><legend className="label mb-2">Pages to copy</legend><div className="flex flex-wrap gap-2">{(pages.data ?? []).map((page) => <button key={page.slug} type="button" className="chip" aria-pressed={chosen.includes(page.slug)} onClick={() => setChosen(chosen.includes(page.slug) ? chosen.filter((slug) => slug !== page.slug) : [...chosen, page.slug].slice(0, 20))}>{page.title}</button>)}</div></fieldset>
      </form>
    </Modal>
  );
}

function BranchCard({ branch, onChange }: { branch: BranchRecord; onChange: () => void }) {
  const { canEdit } = useAdmin();
  const [busy, setBusy] = useState(false);
  const [conflicts, setConflicts] = useState<MergeConflict[] | null>(null);
  const count = branch.entries.reduce((sum, entry) => sum + entry.changes.length, 0);
  const clashes = branch.entries.flatMap((entry) => entry.conflicts);
  const merge = async (strategy?: "ours" | "theirs") => {
    setBusy(true);
    try {
      const result = await api("POST /api/agents/branches/:slug/merge", { params: { slug: branch.slug }, body: strategy ? { strategy } : {} });
      toast(`Merged into ${plural(result.pages.length, "page")}. Publish them when you are ready.`);
      setConflicts(null);
      onChange();
    } catch (error) {
      if (isCode(error, "MERGE_CONFLICT")) setConflicts(Array.isArray(error.details) ? error.details.filter(isConflict) : clashes);
      else toast(errorMessage(error), "warn");
    } finally { setBusy(false); }
  };
  const discard = async () => {
    if (!(await confirmDialog({ title: `Discard ${branch.label}?`, body: "The branch and its edits are removed for good.", confirmLabel: "Discard branch", tone: "danger" }))) return;
    try { await api("DELETE /api/agents/branches/:slug", { params: { slug: branch.slug } }); toast("Branch discarded."); onChange(); } catch (error) { toast(errorMessage(error), "warn"); }
  };
  return (
    <li className="card p-5">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3"><div className="min-w-0 flex-1 basis-52"><h2 className="flex flex-wrap items-center gap-2 font-medium"><GitBranch size={16} className="text-sky" aria-hidden />{branch.label}{branch.status === "merged" ? <Badge tone="ok">Merged</Badge> : clashes.length > 0 ? <Badge tone="warn">{plural(clashes.length, "conflict")}</Badge> : <Badge tone="info">Open</Badge>}</h2><p className="mt-0.5 text-xs text-dim"><span className="num">{branch.slug}</span>, {plural(count, "change")}, updated {timeAgo(branch.updatedAt).toLowerCase()}</p></div>
        {branch.status === "open" && <div className="flex gap-2"><Button size="sm" variant="danger" icon={Trash2} disabled={!canEdit} onClick={() => void discard()}>Discard</Button><Button size="sm" variant="primary" icon={GitMerge} busy={busy} disabled={!canEdit} onClick={() => (clashes.length > 0 ? setConflicts(clashes) : void merge())}>Merge</Button></div>}</div>
      <ul className="mt-4 grid gap-4 border-t border-line pt-4">{branch.entries.map((entry, i) => { const url = branch.previewUrls[i]; return <li key={entry.pageSlug}><p className="mb-2 flex items-center gap-3 text-[0.8125rem] font-medium">{entry.pageSlug}<span className="num text-xs font-normal text-dim">from rev {entry.baseRev}</span>{url && branch.status === "open" && <a href={url} target="_blank" rel="noopener" className="ml-auto flex items-center gap-1.5 text-xs text-soft hover:text-ink"><ExternalLink size={13} aria-hidden />Open preview</a>}</p><ChangeChips changes={entry.changes} /></li>; })}</ul>
      {conflicts && <Modal title={plural(conflicts.length, "conflict")} description="The site and the branch both changed these fields. Choose which side wins. Everything else merges as usual." width="48rem" onClose={() => setConflicts(null)} footer={<><Button busy={busy} onClick={() => void merge("ours")}>Keep the site's values</Button><Button variant="primary" busy={busy} onClick={() => void merge("theirs")}>Use the branch's values</Button></>}><Conflicts conflicts={conflicts} /></Modal>}
    </li>
  );
}

export default function Branches({ onChange }: { onChange: () => void }) {
  const { canEdit } = useAdmin();
  const branches = useApi("GET /api/agents/branches");
  const [creating, setCreating] = useState(false);
  const refresh = () => { void branches.reload(); onChange(); };
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p className="max-w-prose text-soft">A branch is a private copy of some pages. Agents can edit it without touching the drafts, and you merge it when it looks right.</p><Button variant="primary" icon={Plus} disabled={!canEdit} onClick={() => setCreating(true)}>Create branch</Button></div>
      {branches.error && !branches.data ? <ErrorState message={branches.error.message} onRetry={() => void branches.reload()} /> : !branches.data ? <Skeleton className="h-40" /> : branches.data.length === 0 ? <Empty icon={GitBranch} title="No branches" body="Create one to try a change without touching the drafts." /> : <ul className="grid gap-4 xl:grid-cols-2">{branches.data.map((branch) => <BranchCard key={branch.slug} branch={branch} onChange={refresh} />)}</ul>}
      {creating && <Create onClose={() => setCreating(false)} onCreated={() => { setCreating(false); refresh(); }} />}
    </>
  );
}
