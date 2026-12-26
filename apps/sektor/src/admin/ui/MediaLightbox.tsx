import { X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

/** Full-screen image viewer: fit by default, click or +/- to zoom, Escape or the backdrop to close. */
export function MediaLightbox({ src, alt, caption, onClose }: { src: string; alt: string; caption?: string; onClose: () => void }) {
  const [zoom, setZoom] = useState(1);
  const open = useCallback((node: HTMLDialogElement | null) => { if (node && !node.open) node.showModal(); }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "+" || event.key === "=") setZoom((z) => Math.min(4, z + 0.5));
      if (event.key === "-") setZoom((z) => Math.max(1, z - 0.5));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <dialog ref={open} aria-label={caption ?? "Image"} data-testid="media-lightbox" onCancel={(event) => { event.preventDefault(); onClose(); }}
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      className="anim-fade m-0 h-dvh max-h-none w-dvw max-w-none bg-transparent p-0 text-ink backdrop:bg-[var(--adm-overlay)]">
      <div className="flex h-full flex-col" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
        <div className="flex items-center gap-2 p-3">
          <p className="min-w-0 flex-1 truncate rounded-md bg-card/90 px-3 py-1.5 text-xs text-soft">{caption}</p>
          <button type="button" className="icon-btn bg-card/90" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z - 0.5))}><ZoomOut size={16} aria-hidden /></button>
          <span className="num rounded-md bg-card/90 px-2 py-1 text-xs">{Math.round(zoom * 100)}%</span>
          <button type="button" className="icon-btn bg-card/90" aria-label="Zoom in" disabled={zoom >= 4} onClick={() => setZoom((z) => Math.min(4, z + 0.5))}><ZoomIn size={16} aria-hidden /></button>
          <button type="button" className="icon-btn bg-card/90" aria-label="Close" onClick={onClose} autoFocus><X size={16} aria-hidden /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-4 pt-0" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
          <img src={src} alt={alt} onClick={() => setZoom((z) => (z >= 4 ? 1 : z + 1))}
            className="mx-auto block cursor-zoom-in rounded-md object-contain"
            style={zoom === 1 ? { maxHeight: "100%", maxWidth: "100%" } : { width: `${zoom * 100}%`, maxWidth: "none" }} />
        </div>
      </div>
    </dialog>
  );
}
