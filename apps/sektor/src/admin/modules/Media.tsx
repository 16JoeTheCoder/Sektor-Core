import { MEDIA_LIMITS, MEDIA_MIMES, type MediaAsset } from "@sektor/core";
import { Check, CircleAlert, ImageOff, LoaderCircle, Trash2, Upload, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent } from "react";
import { ACCEPT } from "../fields/MediaPicker";
import { api, errorMessage, isCode, uploadMedia } from "../lib/api";
import { useAdmin } from "../lib/context";
import { confirmDialog, toast } from "../lib/dialog";
import { formatBytes, formatDateTime, formatNumber, pageUrl, plural } from "../lib/format";
import { Link, navigate, useRoute } from "../lib/router";
import { useApi } from "../lib/use-api";
import { AgentButton } from "../ui/AgentButton";
import { MediaLightbox } from "../ui/MediaLightbox";
import { Badge, Button, CopyButton, cx, Empty, ErrorState, Field, PageHeader, Ring, SearchInput, SkeletonGrid, SlideOver } from "../ui/kit";

const FORMATS = [{ id: "image/png", label: "PNG" }, { id: "image/webp", label: "WebP" }, { id: "image/jpeg", label: "JPEG" }, { id: "image/svg+xml", label: "SVG" }, { id: "image/avif", label: "AVIF" }, { id: "image/gif", label: "GIF" }] as const;
const formatLabel = (mime: string) => FORMATS.find((format) => format.id === mime)?.label ?? mime.replace("image/", "");
const SHAPES = [
  { id: "wide", label: "Wide", w: 16, h: 8, match: (ratio: number) => ratio >= 1.6 }, { id: "landscape", label: "Landscape", w: 14, h: 10, match: (ratio: number) => ratio > 1.1 && ratio < 1.6 },
  { id: "square", label: "Square", w: 11, h: 11, match: (ratio: number) => ratio >= 0.9 && ratio <= 1.1 }, { id: "portrait", label: "Portrait", w: 9, h: 13, match: (ratio: number) => ratio > 0 && ratio < 0.9 },
] as const;

interface Job { id: number; name: string; progress: number; state: "uploading" | "done" | "duplicate" | "failed"; message?: string }
let jobId = 0;

function usedInLink(entry: string): { admin: string; live: string; label: string } {
  if (entry.startsWith("blog/")) return { admin: `/admin/${entry}`, live: `/${entry}`, label: `Post: ${entry.slice(5)}` };
  return { admin: `/admin/pages/${entry}`, live: pageUrl(entry), label: `Page: ${entry}` };
}

function FocalPicker({ asset, x, y, disabled, onChange }: { asset: MediaAsset; x: number; y: number; disabled: boolean; onChange: (x: number, y: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const clamp = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1000) / 1000;
  // The frame takes its size from the stored dimensions, so clicks land correctly before the image has loaded.
  const known = asset.width > 0 && asset.height > 0;
  const frame = known ? { aspectRatio: `${asset.width} / ${asset.height}`, width: `min(100%, ${Math.round((288 * asset.width) / asset.height)}px)` } : undefined;
  const place = (event: { clientX: number; clientY: number }) => {
    const bounds = box.current?.getBoundingClientRect();
    if (bounds && bounds.width > 0) onChange(clamp((event.clientX - bounds.left) / bounds.width), clamp((event.clientY - bounds.top) / bounds.height));
  };
  const onKey = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 0.1 : 0.01;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!move || disabled) return;
    event.preventDefault();
    onChange(clamp(x + (move[0] ?? 0)), clamp(y + (move[1] ?? 0)));
  };
  return (
    <div className="grid gap-3">
      <div className="checker grid place-items-center overflow-hidden rounded-lg border border-line">
        <div ref={box} data-testid="focal-picker" role="slider" tabIndex={disabled ? -1 : 0} aria-label="Focal point. Use the arrow keys to move it." aria-disabled={disabled} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(x * 100)} aria-valuetext={`${Math.round(x * 100)}% from the left, ${Math.round(y * 100)}% from the top`} onKeyDown={onKey}
          onPointerDown={(event) => { if (disabled) return; event.currentTarget.setPointerCapture(event.pointerId); place(event); }} onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) place(event); }} onClick={(event) => { if (!disabled && event.detail > 0) place(event); }} style={frame}
          className="relative max-w-full cursor-crosshair touch-none select-none">
          <img src={asset.url} alt={asset.alt} draggable={false} className={known ? "block h-full w-full" : "block max-h-72 min-h-24 min-w-24 max-w-full"} />
          <span className="pointer-events-none absolute inset-y-0 w-px bg-white/70 mix-blend-difference" style={{ left: `${x * 100}%` }} /><span className="pointer-events-none absolute inset-x-0 h-px bg-white/70 mix-blend-difference" style={{ top: `${y * 100}%` }} />
          <span className="pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-blue/70 shadow-[0_0_0_2px_#060a13]" style={{ left: `${x * 100}%`, top: `${y * 100}%` }} />
        </div>
      </div>
      <div className="grid grid-cols-[16fr_9fr_5fr] gap-2" aria-hidden>
        {["16/9", "1/1", "9/16"].map((ratio) => <div key={ratio} className="min-w-0"><img src={asset.url} alt="" className="checker h-20 w-full rounded-md border border-line object-cover" style={{ objectPosition: `${x * 100}% ${y * 100}%` }} /><p className="num mt-1 text-2xs text-dim">{ratio.replace("/", ":")}</p></div>)}
      </div>
      <p className="num flex justify-between text-xs text-soft"><span>x {Math.round(x * 100)}%</span><span>y {Math.round(y * 100)}%</span></p>
    </div>
  );
}

function Inspector({ asset, onClose, onChange, onDelete }: { asset: MediaAsset; onClose: () => void; onChange: (asset: MediaAsset) => void; onDelete: (asset: MediaAsset) => void }) {
  const [zoom, setZoom] = useState(false);
  const { canEdit } = useAdmin();
  const ids = { alt: useId(), tags: useId() };
  const [focal, setFocal] = useState({ x: asset.focalX, y: asset.focalY });
  const [alt, setAlt] = useState(asset.alt);
  const [tags, setTags] = useState(asset.tags);
  const [tagText, setTagText] = useState("");
  const [busy, setBusy] = useState(false);
  const dirty = focal.x !== asset.focalX || focal.y !== asset.focalY || alt !== asset.alt || tags.join("\n") !== asset.tags.join("\n");
  const close = async () => { if (!dirty || (await confirmDialog({ title: "Close without saving?", body: "Your changes to this file have not been saved.", confirmLabel: "Discard changes", tone: "danger" }))) onClose(); };
  const addTag = () => { const tag = tagText.trim().toLowerCase().slice(0, 40); if (tag && !tags.includes(tag) && tags.length < 16) setTags([...tags, tag]); setTagText(""); };
  const save = async () => {
    setBusy(true);
    try { onChange(await api("PUT /api/media/:id", { params: { id: asset.id }, body: { focalX: focal.x, focalY: focal.y, alt, tags } })); toast("File details saved."); } catch (error) { toast(errorMessage(error), "warn"); } finally { setBusy(false); }
  };
  const remove = async () => {
    const used = asset.usedIn.length > 0;
    if (!(await confirmDialog({ title: `Delete ${asset.filename}?`, body: used ? `It is used in ${plural(asset.usedIn.length, "place")}. Those images will break.` : "The file is removed from storage for good.", confirmLabel: "Delete file", tone: "danger" }))) return;
    try { await api("DELETE /api/media/:id", { params: { id: asset.id }, query: used ? { force: 1 } : {} }); onDelete(asset); toast(`${asset.filename} deleted.`); }
    catch (error) { toast(isCode(error, "CONFLICT") ? "This file was just added to a page. Reload and check where it is used." : errorMessage(error), "warn"); }
  };
  return (
    <SlideOver title={asset.filename} onClose={() => void close()} testId="media-inspector" width="29rem" footer={<><Button variant="danger" icon={Trash2} disabled={!canEdit} onClick={() => void remove()} className="mr-auto">Delete file</Button><Button variant="primary" busy={busy} disabled={!canEdit || !dirty} onClick={() => void save()}>Save details</Button></>}>
      <div className="grid gap-6">
        <section aria-label="Focal point"><FocalPicker asset={asset} x={focal.x} y={focal.y} disabled={!canEdit} onChange={(x, y) => setFocal({ x, y })} /></section>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setZoom(true)} testId="media-open-lightbox">View full size</Button>
          <AgentButton source="media" label={asset.filename} targetRef={`@media:${asset.id}`} focus={{ kind: "media", recordId: asset.id }} prompt={asset.alt ? undefined : "Write accurate alt text for this image from its file name and where it is used."} />
        </div>
        {zoom && <MediaLightbox src={asset.url} alt={asset.alt} caption={asset.filename} onClose={() => setZoom(false)} />}
        <Field label="Alt text" id={ids.alt} error={alt.trim() ? null : "Describe the image for people who can't see it."}><textarea id={ids.alt} className="input min-h-16!" rows={2} maxLength={300} disabled={!canEdit} value={alt} onChange={(event) => setAlt(event.target.value)} /></Field>
        <Field label="Tags" id={ids.tags}>
          <div className="input flex flex-wrap items-center gap-1.5 px-2!">
            {tags.map((tag) => <span key={tag} className="chip min-h-6! pr-1!">{tag}<button type="button" aria-label={`Remove tag ${tag}`} disabled={!canEdit} onClick={() => setTags(tags.filter((item) => item !== tag))} className="grid size-4 place-items-center rounded-full hover:bg-raised"><X size={11} aria-hidden /></button></span>)}
            <input id={ids.tags} className="min-w-24 flex-1 bg-transparent px-1 outline-none" value={tagText} disabled={!canEdit || tags.length >= 16} placeholder={tags.length ? "" : "Add a tag"} onChange={(event) => setTagText(event.target.value)} onBlur={addTag}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); addTag(); } else if (event.key === "Backspace" && !tagText) setTags(tags.slice(0, -1)); }} />
          </div>
        </Field>
        <section>
          <h3 className="label mb-2">Used in</h3>
          {asset.usedIn.length === 0 ? <p className="text-[0.8125rem] text-dim">Not used anywhere yet.</p> : <ul className="grid gap-1.5">{asset.usedIn.map((entry) => { const target = usedInLink(entry); return <li key={entry} className="well flex items-center gap-2 px-3 py-1.5"><Link href={target.admin} className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium hover:text-sky">{target.label}</Link><a href={target.live} target="_blank" rel="noopener" className="text-xs text-soft underline underline-offset-2 hover:text-ink">View live</a></li>; })}</ul>}
        </section>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-line pt-5 text-[0.8125rem]">
          <div><dt className="text-xs text-dim">Dimensions</dt><dd className="num">{asset.width > 0 ? `${asset.width} × ${asset.height}` : "Unknown"}</dd></div><div><dt className="text-xs text-dim">Size</dt><dd className="num">{formatBytes(asset.bytes)}</dd></div>
          <div><dt className="text-xs text-dim">Format</dt><dd>{formatLabel(asset.mime)}</dd></div><div><dt className="text-xs text-dim">Uploaded</dt><dd>{formatDateTime(asset.createdAt)}</dd></div>
          <div className="col-span-2 min-w-0"><dt className="text-xs text-dim">Content hash</dt><dd className="num truncate text-xs" title={asset.contentHash}>{asset.contentHash}</dd></div>
        </dl>
        <div className="well flex items-center gap-2 p-1.5 pl-3"><code className="num min-w-0 flex-1 truncate text-xs">{asset.url}</code><CopyButton text={asset.url} /></div>
      </div>
    </SlideOver>
  );
}

export default function Media() {
  const { canEdit } = useAdmin();
  const route = useRoute();
  const media = useApi("GET /api/media");
  const [query, setQuery] = useState("");
  const [format, setFormat] = useState<string | null>(null);
  const [shape, setShape] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [over, setOver] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const wantsUpload = route.query.get("upload") === "1";
  useEffect(() => { if (wantsUpload) { input.current?.click(); void navigate("/admin/media", { replace: true }); } }, [wantsUpload]);

  const patch = (id: number, change: Partial<Job>) => setJobs((list) => list.map((job) => (job.id === id ? { ...job, ...change } : job)));
  const addFiles = async (files: File[]) => {
    const queued = files.map((file) => ({ file, job: { id: ++jobId, name: file.name, progress: 0, state: "uploading" } satisfies Job }));
    setJobs((list) => [...queued.map((entry) => entry.job), ...list].slice(0, 20));
    const run = async ({ file, job }: (typeof queued)[number]) => {
      if (!(MEDIA_MIMES as readonly string[]).includes(file.type)) return patch(job.id, { state: "failed", message: "Use PNG, JPEG, WebP, GIF, AVIF or SVG." });
      if (file.size > MEDIA_LIMITS.maxBytes) return patch(job.id, { state: "failed", message: `Larger than ${formatBytes(MEDIA_LIMITS.maxBytes)}.` });
      try {
        const { asset, deduped } = await uploadMedia(file, (progress) => patch(job.id, { progress }));
        patch(job.id, { progress: 1, state: deduped ? "duplicate" : "done", message: deduped ? `Already stored as ${asset.filename}. No copy was made.` : undefined });
        media.set((data) => (data ? { ...data, assets: [asset, ...data.assets.filter((item) => item.id !== asset.id)], totalBytes: data.totalBytes + (deduped ? 0 : asset.bytes) } : data));
      } catch (error) { patch(job.id, { state: "failed", message: errorMessage(error) }); }
    };
    // Three at a time keeps progress honest on slow connections.
    const pending = [...queued];
    await Promise.all(Array.from({ length: 3 }, async () => { for (let next = pending.shift(); next; next = pending.shift()) await run(next); }));
  };
  const onDrop = (event: DragEvent) => { event.preventDefault(); setOver(false); if (canEdit) void addFiles([...event.dataTransfer.files]); };

  const assets = media.data?.assets ?? [];
  const needle = query.trim().toLowerCase();
  const ratio = SHAPES.find((item) => item.id === shape);
  const shown = assets.filter((asset) => (!format || asset.mime === format) && (!ratio || ratio.match(asset.aspectRatio)) && (!needle || `${asset.filename} ${asset.alt} ${asset.tags.join(" ")} ${asset.usedIn.join(" ")}`.toLowerCase().includes(needle)));
  const open = assets.find((asset) => asset.id === openId);
  const used = media.data ? (media.data.totalBytes / media.data.quotaBytes) * 100 : 0;
  const present = FORMATS.filter((item) => item.id !== "image/gif" || assets.some((asset) => asset.mime === item.id));
  const missingAlt = assets.filter((asset) => !asset.alt.trim()).length;

  return (
    <div onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setOver(true); } }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }} onDrop={onDrop}>
      <PageHeader title="Media" detail={media.data && plural(assets.length, "file")}><Button variant="primary" icon={Upload} disabled={!canEdit} onClick={() => input.current?.click()}>Upload files</Button></PageHeader>
      <div className="mb-4 grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <section className="card flex items-center gap-5 p-5" aria-label="Storage">
          <Ring value={Math.max(used, media.data && media.data.totalBytes > 0 ? 1 : 0)} size={84} stroke={8} color={used > 85 ? "var(--adm-warning)" : "var(--adm-accent)"} label={`${used.toFixed(1)} percent of storage used`}><span className="text-sm">{used > 0 && used < 0.1 ? "<0.1" : used < 10 ? used.toFixed(1) : Math.round(used)}%</span></Ring>
          <div><p className="num text-xl font-semibold">{formatBytes(media.data?.totalBytes ?? 0)}</p><p className="text-xs text-soft">of {formatBytes(media.data?.quotaBytes ?? MEDIA_LIMITS.freeQuotaBytes)} on R2</p><p className={cx("mt-2 text-xs", missingAlt > 0 ? "text-warn" : "text-dim")}>{media.data ? (missingAlt > 0 ? `${plural(missingAlt, "file")} without alt text` : "Every file has alt text") : "Loading"}</p></div>
        </section>
        <label className={cx("flex min-h-32 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed p-5 text-center transition-colors focus-within:border-accent", over ? "border-accent bg-raised" : "border-edge hover:border-accent", !canEdit && "opacity-50")}>
          <Upload size={22} strokeWidth={1.6} className={over ? "text-sky" : "text-dim"} aria-hidden /><span className="font-medium">{over ? "Drop to upload" : "Drop files here or browse"}</span><span className="text-xs text-dim">PNG, JPEG, WebP, GIF, AVIF or SVG, up to {formatBytes(MEDIA_LIMITS.maxBytes)}</span>
          <input ref={input} data-testid="media-upload-input" type="file" multiple accept={ACCEPT} disabled={!canEdit} className="sr-only" onChange={(event) => { void addFiles([...(event.target.files ?? [])]); event.target.value = ""; }} />
        </label>
      </div>
      {jobs.length > 0 && (
        <section className="card mb-4 p-4" aria-label="Uploads" aria-live="polite">
          <div className="mb-2 flex items-center justify-between"><h2 className="text-[0.8125rem] font-semibold">Uploads</h2><Button size="sm" variant="ghost" onClick={() => setJobs((list) => list.filter((job) => job.state === "uploading"))}>Clear finished</Button></div>
          <ul className="grid gap-x-8 gap-y-2.5 md:grid-cols-2">
            {jobs.map((job) => (
              <li key={job.id} className="flex items-start gap-3">
                {job.state === "uploading" ? <LoaderCircle size={16} className="mt-0.5 shrink-0 animate-spin text-sky" aria-hidden /> : job.state === "failed" ? <CircleAlert size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden /> : <Check size={16} className="mt-0.5 shrink-0 text-ok" aria-hidden />}
                <div className="min-w-0 flex-1"><div className="flex justify-between gap-3 text-[0.8125rem]"><span className="truncate">{job.name}</span><span className="num shrink-0 text-xs text-soft">{job.state === "uploading" ? `${Math.round(job.progress * 100)}%` : job.state === "failed" ? "Failed" : job.state === "duplicate" ? "Duplicate" : "Uploaded"}</span></div>
                  {job.state === "uploading" && <div role="progressbar" aria-label={job.name} aria-valuenow={Math.round(job.progress * 100)} aria-valuemin={0} aria-valuemax={100} className="mt-1.5 h-1 overflow-hidden rounded-full bg-raised"><div className="h-full origin-left rounded-full bg-accent transition-transform" style={{ transform: `scaleX(${job.progress})` }} /></div>}
                  {job.message && <p className="text-xs text-soft">{job.message}</p>}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="mb-5 flex flex-wrap items-center gap-x-5 gap-y-3">
        <SearchInput value={query} onChange={setQuery} label="Search media" className="w-full sm:w-64" />
        <div role="group" aria-label="Format" className="flex flex-wrap gap-1.5">{present.map((item) => { const count = assets.filter((asset) => asset.mime === item.id).length; return <button key={item.id} type="button" className="chip" aria-pressed={format === item.id} disabled={count === 0} onClick={() => setFormat(format === item.id ? null : item.id)} style={count === 0 ? { opacity: 0.5 } : undefined}>{item.label}<span className="num text-2xs text-dim">{count}</span></button>; })}</div>
        <div role="group" aria-label="Shape" className="flex flex-wrap gap-1.5">{SHAPES.map((item) => <button key={item.id} type="button" className="chip" aria-pressed={shape === item.id} onClick={() => setShape(shape === item.id ? null : item.id)}><span className="rounded-[2px] border border-current" style={{ width: item.w, height: item.h }} aria-hidden />{item.label}</button>)}</div>
      </div>
      {media.error && !media.data ? <ErrorState message={media.error.message} onRetry={() => void media.reload()} /> : !media.data ? <SkeletonGrid count={8} className="h-52" /> : shown.length === 0 ? (
        <Empty icon={ImageOff} title={assets.length === 0 ? "No media yet" : "No files match"} body={assets.length === 0 ? "Uploaded images appear here, ready to use on any page." : "Clear a filter or try another search."}>{assets.length > 0 && <Button onClick={() => { setQuery(""); setFormat(null); setShape(null); }}>Clear filters</Button>}</Empty>
      ) : (
        <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 sm:gap-4">
          {shown.map((asset) => (
            <li key={asset.id} data-testid="media-card" className="card card-link relative overflow-hidden">
              <div className="checker aspect-4/3"><img src={asset.url} alt={asset.alt} loading="lazy" decoding="async" className="h-full w-full object-cover" style={{ objectPosition: `${asset.focalX * 100}% ${asset.focalY * 100}%` }} /></div>
              <div className="p-3"><button type="button" onClick={() => setOpenId(asset.id)} className="block w-full truncate text-left text-[0.8125rem] font-medium after:absolute after:inset-0">{asset.filename}</button>
                <p className="num mt-0.5 truncate text-xs text-dim">{asset.width > 0 ? `${formatNumber(asset.width)}×${formatNumber(asset.height)}` : "Vector"}, {formatBytes(asset.bytes)}</p>
                <p className="mt-2 flex flex-wrap gap-1.5"><Badge>{formatLabel(asset.mime)}</Badge>{asset.usedIn.length > 0 && <Badge tone="info">{plural(asset.usedIn.length, "use")}</Badge>}{!asset.alt.trim() && <Badge tone="warn">No alt text</Badge>}</p></div>
            </li>
          ))}
        </ul>
      )}
      {open && <Inspector key={open.id} asset={open} onClose={() => setOpenId(null)} onChange={(next) => media.set((data) => (data ? { ...data, assets: data.assets.map((item) => (item.id === next.id ? next : item)) } : data))}
        onDelete={(gone) => { setOpenId(null); media.set((data) => (data ? { ...data, assets: data.assets.filter((item) => item.id !== gone.id), totalBytes: data.totalBytes - gone.bytes } : data)); }} />}
    </div>
  );
}
