import { Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "./kit";

interface SplitPaneProps {
  left: ReactNode;
  right: ReactNode;
  /** localStorage key for the left width and collapse state. */
  storageKey: string;
  defaultWidth?: number;
  min?: number;
  max?: number;
  /** Narrow screens show one pane at a time; the parent picks which. */
  mobilePane?: "left" | "right";
  leftLabel?: string;
  rightLabel?: string;
  className?: string;
  testId?: string;
}

interface Saved { width: number; collapsed: boolean; maximized: boolean }
const read = (key: string, fallback: Saved): Saved => {
  try { return { ...fallback, ...(JSON.parse(localStorage.getItem(key) ?? "{}") as Partial<Saved>) }; } catch { return fallback; }
};

/**
 * Two resizable panes. Drag the divider (pointer capture, so the drag survives the iframe), use the arrow keys on it,
 * double-click to reset, collapse the left pane or maximise the right one. The choice is remembered.
 */
export function SplitPane({ left, right, storageKey, defaultWidth = 416, min = 300, max = 760, mobilePane = "left", leftLabel = "Editor", rightLabel = "Preview", className, testId }: SplitPaneProps) {
  const [state, setState] = useState<Saved>(() => read(storageKey, { width: defaultWidth, collapsed: false, maximized: false }));
  const [dragging, setDragging] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const clamp = useCallback((value: number) => Math.round(Math.min(Math.max(value, min), Math.min(max, (root.current?.clientWidth ?? 1600) - 320))), [min, max]);

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* storage may be blocked */ }
  }, [state, storageKey]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || !root.current) return;
    const box = root.current.getBoundingClientRect();
    setState((prev) => ({ ...prev, collapsed: false, maximized: false, width: clamp(event.clientX - box.left) }));
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = event.shiftKey ? 64 : 16;
    if (event.key === "ArrowLeft") setState((prev) => ({ ...prev, width: clamp(prev.width - step) }));
    else if (event.key === "ArrowRight") setState((prev) => ({ ...prev, width: clamp(prev.width + step) }));
    else if (event.key === "Home") setState((prev) => ({ ...prev, width: min }));
    else if (event.key === "End") setState((prev) => ({ ...prev, width: clamp(max) }));
    else if (event.key === "Enter") setState((prev) => ({ ...prev, collapsed: !prev.collapsed }));
    else return;
    event.preventDefault();
  };

  const hideLeft = state.collapsed || state.maximized;
  return (
    <div ref={root} data-testid={testId} className={cx("relative flex min-h-0 min-w-0 flex-1", dragging && "cursor-col-resize select-none", className)}
      style={{ "--split-w": `${state.width}px` } as React.CSSProperties}>
      <div data-testid={testId ? `${testId}-left` : undefined} aria-label={leftLabel}
        className={cx("min-h-0 min-w-0 flex-col bg-card lg:w-[var(--split-w)] lg:shrink-0", mobilePane === "left" ? "flex w-full" : "hidden", hideLeft ? "lg:hidden" : "lg:flex")}>
        {left}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${leftLabel.toLowerCase()} and ${rightLabel.toLowerCase()}`}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={state.width}
        tabIndex={0}
        data-testid={testId ? `${testId}-handle` : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={() => setState({ width: defaultWidth, collapsed: false, maximized: false })}
        onKeyDown={onKeyDown}
        title="Drag to resize. Double-click to reset."
        className={cx("group relative z-10 hidden w-2 shrink-0 cursor-col-resize touch-none border-x border-line bg-side outline-none hover:bg-raised focus-visible:bg-raised", hideLeft ? "" : "lg:block", dragging && "bg-raised")}
      >
        <span className={cx("absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full transition-colors", dragging ? "bg-accent" : "bg-transparent group-hover:bg-accent/60 group-focus-visible:bg-accent")} aria-hidden />
      </div>
      <div className={cx("relative min-h-0 min-w-0 flex-1 flex-col", mobilePane === "right" ? "flex" : "hidden lg:flex")} aria-label={rightLabel}>
        <div className="absolute top-2 left-2 z-20 hidden gap-1 lg:flex">
          <button type="button" className="icon-btn bg-card/90 shadow-sm" data-testid={testId ? `${testId}-collapse` : undefined}
            aria-label={hideLeft ? `Show ${leftLabel.toLowerCase()}` : `Hide ${leftLabel.toLowerCase()}`} aria-pressed={hideLeft}
            onClick={() => setState((prev) => ({ ...prev, collapsed: !hideLeft, maximized: false }))}>
            {hideLeft ? <PanelLeftOpen size={15} aria-hidden /> : <PanelLeftClose size={15} aria-hidden />}
          </button>
          <button type="button" className="icon-btn bg-card/90 shadow-sm" aria-label={state.maximized ? "Restore panes" : `Maximise ${rightLabel.toLowerCase()}`} aria-pressed={state.maximized}
            onClick={() => setState((prev) => ({ ...prev, maximized: !prev.maximized, collapsed: false }))}>
            {state.maximized ? <Minimize2 size={15} aria-hidden /> : <Maximize2 size={15} aria-hidden />}
          </button>
        </div>
        {right}
        {/* Keeps the iframe from swallowing pointer events mid-drag. */}
        {dragging && <div className="absolute inset-0 z-30" aria-hidden />}
      </div>
    </div>
  );
}
