import { PREVIEW_PARAM, type FactValue, type InspectResultMessage, type PreviewMessage, type PreviewUpdateMessage, type SectionInstance, type TargetPickedMessage, type ThemeTokens } from "@sektor/core";
import { Monitor, RotateCw, Smartphone, Tablet } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { pageUrl } from "../../lib/format";
import { cx, IconButton, Segmented } from "../../ui/kit";

export type Viewport = "desktop" | "tablet" | "mobile";
const WIDTHS: Record<Viewport, number> = { desktop: 1280, tablet: 768, mobile: 375 };

const FROM_PREVIEW = new Set(["SEKTOR_PREVIEW_READY", "SEKTOR_SECTION_SELECT", "SEKTOR_TARGET_PICKED", "SEKTOR_INSPECT_RESULT"]);
const isFromPreview = (data: unknown): data is Extract<PreviewMessage, { type: "SEKTOR_PREVIEW_READY" | "SEKTOR_SECTION_SELECT" | "SEKTOR_TARGET_PICKED" | "SEKTOR_INSPECT_RESULT" }> =>
  typeof data === "object" && data !== null && "type" in data && FROM_PREVIEW.has(String(data.type));

/** One-shot commands for the iframe. A new `nonce` re-sends the same command. */
export type PreviewCommand = { kind: "scroll"; sectionId: string; nonce: number } | { kind: "inspect"; requestId: string; nonce: number };

interface Props {
  slug: string; sections: SectionInstance[]; facts: Record<string, FactValue>; theme: ThemeTokens | null; selectedId: string | null;
  onSelect: (id: string) => void; status: ReactNode;
  /** Click-to-target crosshair. */
  targeting?: boolean;
  onTargetPicked?: (picked: TargetPickedMessage) => void;
  onInspectResult?: (result: InspectResultMessage) => void;
  command?: PreviewCommand | null;
  testId?: string;
  /** Leaves room for the split-pane controls overlaid at the top left. */
  leftInset?: boolean;
}
/** The real Astro page in an iframe. Its src never changes while typing; edits travel by postMessage. */
export function PreviewPane({ slug, sections, facts, theme, selectedId, onSelect, status, targeting = false, onTargetPicked, onInspectResult, command, testId, leftInset = false }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<Viewport>("desktop");
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [ready, setReady] = useState(false);
  const latest = useRef<PreviewUpdateMessage>({ type: "SEKTOR_PREVIEW_UPDATE", slug, sections, facts, selectedId });
  latest.current = { type: "SEKTOR_PREVIEW_UPDATE", slug, sections, facts, selectedId, ...(theme ? { theme } : {}) };

  const send = useCallback(() => frame.current?.contentWindow?.postMessage(latest.current, location.origin), []);
  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow || !isFromPreview(event.data)) return;
      const data = event.data;
      if (data.type === "SEKTOR_PREVIEW_READY" && data.slug === slug) { setReady(true); send(); }
      else if (data.type === "SEKTOR_SECTION_SELECT" && data.slug === slug) onSelect(data.sectionId);
      else if (data.type === "SEKTOR_TARGET_PICKED") onTargetPicked?.(data);
      else if (data.type === "SEKTOR_INSPECT_RESULT") onInspectResult?.(data);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [slug, onSelect, send, onTargetPicked, onInspectResult]);
  const post = useCallback((message: PreviewMessage) => frame.current?.contentWindow?.postMessage(message, location.origin), []);
  useEffect(() => { if (ready) post({ type: "SEKTOR_TARGET_MODE", on: targeting }); }, [ready, targeting, post]);
  useEffect(() => {
    if (!ready || !command) return;
    // Give a fresh render a frame to land before scrolling.
    const id = window.setTimeout(() => post(command.kind === "scroll" ? { type: "SEKTOR_SCROLL_TO_SECTION", sectionId: command.sectionId, highlight: true } : { type: "SEKTOR_INSPECT_REQUEST", requestId: command.requestId }), 120);
    return () => window.clearTimeout(id);
  }, [ready, command, post]);
  useEffect(() => {
    if (!ready) return;
    const request = requestAnimationFrame(send);
    return () => cancelAnimationFrame(request);
  }, [ready, sections, facts, theme, selectedId, send]);

  useLayoutEffect(() => {
    const node = stage.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => { if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height }); });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const width = WIDTHS[viewport];
  const scale = size.width > 0 ? Math.min(1, size.width / width) : 1;

  return (
    <section aria-label="Live preview" data-testid={testId} className={cx("flex min-h-0 min-w-0 flex-1 flex-col bg-canvas", targeting && "ring-2 ring-accent ring-inset")}>
      <div className={cx("flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-1.5", leftInset && "lg:pl-24")}>
        <Segmented label="Preview width" value={viewport} onChange={setViewport} options={[
          { value: "desktop", label: "Desktop, 1280 pixels", icon: Monitor, testId: "viewport-desktop", iconOnly: true },
          { value: "tablet", label: "Tablet, 768 pixels", icon: Tablet, testId: "viewport-tablet", iconOnly: true },
          { value: "mobile", label: "Mobile, 375 pixels", icon: Smartphone, testId: "viewport-mobile", iconOnly: true },
        ]} />
        <span className="num hidden text-xs text-dim sm:inline">{width} px at {Math.round(scale * 100)}%</span>
        <IconButton label="Reload preview" icon={RotateCw} onClick={() => { setReady(false); frame.current?.contentWindow?.location.reload(); }} />
        <div className="ml-auto flex items-center gap-2">{status}</div>
      </div>
      <div className="min-h-0 flex-1 p-3 sm:p-4">
        <div ref={stage} className="relative h-full w-full overflow-hidden">
          <div className="absolute top-0 left-1/2 h-full -translate-x-1/2 overflow-hidden rounded-lg border border-line bg-canvas" style={{ width: Math.floor(width * scale) }}>
            <iframe ref={frame} data-testid="preview-frame" title="Page preview" src={`${pageUrl(slug)}?${PREVIEW_PARAM}=1`} className="block origin-top-left border-0" style={{ width, height: size.height > 0 ? size.height / scale : "100%", transform: `scale(${scale})` }} />
            <div className={cx("pointer-events-none absolute inset-0 grid place-items-center bg-canvas transition-opacity duration-200", ready && "opacity-0")} role={ready ? undefined : "status"} aria-hidden={ready}><span className="boot-bar" /><span className="sr-only">Loading the preview</span></div>
          </div>
        </div>
      </div>
    </section>
  );
}
