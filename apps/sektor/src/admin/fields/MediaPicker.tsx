import type { MediaAsset, MediaRef } from "@sektor/core";
import { ImageOff, Upload } from "lucide-react";
import { useId, useRef, useState } from "react";
import { safeUrl } from "../../components/markdown";
import { errorMessage, uploadMedia } from "../lib/api";
import { toast } from "../lib/dialog";
import { formatBytes } from "../lib/format";
import { useApi } from "../lib/use-api";
import { Button, Empty, ErrorState, Field, Modal, SearchInput, Skeleton } from "../ui/kit";

export const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml";
export const toRef = (asset: MediaAsset): MediaRef => ({
  assetId: asset.id, url: asset.url, alt: asset.alt, focalX: asset.focalX, focalY: asset.focalY,
  ...(asset.width > 0 && asset.height > 0 ? { width: asset.width, height: asset.height } : {}),
});

export function MediaPicker({ onPick, onClose }: { onPick: (media: MediaRef) => void; onClose: () => void }) {
  const media = useApi("GET /api/media");
  const [query, setQuery] = useState("");
  const [address, setAddress] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const addressId = useId();
  const needle = query.trim().toLowerCase();
  const assets = (media.data?.assets ?? []).filter((asset) => !needle || `${asset.filename} ${asset.alt} ${asset.tags.join(" ")}`.toLowerCase().includes(needle));
  const upload = async (picked: File) => {
    setProgress(0);
    try { onPick(toRef((await uploadMedia(picked, setProgress)).asset)); } catch (error) { toast(errorMessage(error), "warn"); setProgress(null); }
  };
  const valid = /^(\/(?!\/)|https:\/\/)/.test(address.trim()) && safeUrl(address) !== "";
  return (
    <Modal title="Choose an image" onClose={onClose} width="56rem" testId="media-picker" footer={
      <div className="flex w-full flex-wrap items-end gap-2">
        <div className="min-w-48 flex-1"><Field label="Or use an address" id={addressId}><input id={addressId} className="input" value={address} placeholder="/images/photo.png or https://" onChange={(event) => setAddress(event.target.value)} /></Field></div>
        <Button disabled={!valid} onClick={() => onPick({ url: address.trim(), alt: "" })}>Use address</Button>
      </div>
    }>
      <div className="mb-4 flex flex-wrap gap-2">
        <SearchInput value={query} onChange={setQuery} label="Search media" className="min-w-48 flex-1" />
        <input ref={file} type="file" accept={ACCEPT} className="sr-only" tabIndex={-1} aria-label="Upload an image" onChange={(event) => { const picked = event.target.files?.[0]; if (picked) void upload(picked); event.target.value = ""; }} />
        <Button variant="primary" icon={Upload} busy={progress !== null} onClick={() => file.current?.click()}>{progress === null ? "Upload image" : `${Math.round(progress * 100)}%`}</Button>
      </div>
      {media.error && !media.data ? <ErrorState message={media.error.message} onRetry={() => void media.reload()} />
        : !media.data ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-32" />)}</div>
        : assets.length === 0 ? <Empty icon={ImageOff} title={needle ? "No matching images" : "No images yet"} body={needle ? "Try a different search." : "Upload one to use it here."} />
        : (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
            {assets.map((asset) => (
              <li key={asset.id}>
                <button type="button" onClick={() => onPick(toRef(asset))} className="card card-link block w-full overflow-hidden text-left">
                  <img src={asset.url} alt={asset.alt} loading="lazy" className="checker h-28 w-full object-cover" style={{ objectPosition: `${asset.focalX * 100}% ${asset.focalY * 100}%` }} />
                  <span className="block px-3 py-2"><span className="block truncate text-xs font-medium">{asset.filename}</span><span className="num text-2xs text-dim">{asset.width > 0 ? `${asset.width}×${asset.height}, ` : ""}{formatBytes(asset.bytes)}</span></span>
                </button>
              </li>
            ))}
          </ul>
        )}
    </Modal>
  );
}
