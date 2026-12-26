import type { OperatorLaunchContext } from "@sektor/core";
import { X } from "lucide-react";
import { useCallback } from "react";
import { OperatorWorkspace } from "./OperatorWorkspace";

/** Cmd/Ctrl+J: the whole Operator workspace in a near-full-screen sheet over any admin screen. */
export default function OperatorDrawer({ launch, onClose }: { launch: OperatorLaunchContext | null; onClose: () => void }) {
  const open = useCallback((node: HTMLDialogElement | null) => { if (node && !node.open) node.showModal(); }, []);
  return (
    <dialog ref={open} aria-label="Agent" data-testid="operator-drawer" onCancel={(e) => { e.preventDefault(); onClose(); }}
      className="anim-left m-0 ml-auto h-dvh max-h-none w-[min(100vw,96rem)] max-w-none border-0 border-l border-line bg-canvas p-0 text-ink backdrop:bg-[var(--adm-overlay)]">
      <div className="flex h-full flex-col">
        <div className="hidden h-11 shrink-0 items-center gap-2 border-b border-line px-3 lg:flex">
          <span className="text-accent" aria-hidden>✦</span><span className="font-display text-sm font-semibold">Agent</span>
          <kbd className="num rounded border border-line px-1.5 text-2xs text-dim">Ctrl J</kbd>
          <button type="button" className="icon-btn ml-auto" aria-label="Close Agent" onClick={onClose}><X size={16} aria-hidden /></button>
        </div>
        <div className="min-h-0 flex-1"><OperatorWorkspace launch={launch} onClose={onClose} /></div>
      </div>
    </dialog>
  );
}
