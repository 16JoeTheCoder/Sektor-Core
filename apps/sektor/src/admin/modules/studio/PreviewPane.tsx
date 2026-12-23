import { PREVIEW_PARAM, type FactValue, type PreviewMessage, type PreviewUpdateMessage, type SectionInstance, type ThemeTokens } from "@sektor/core";
import { Monitor, RotateCw, Smartphone, Tablet } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { pageUrl } from "../../lib/format";
import { cx, IconButton, Segmented } from "../../ui/kit";

export type Viewport = "desktop" | "tablet" | "mobile";
const WIDTHS: Record<Viewport, number> = { desktop: 1280, tablet: 768, mobile: 375 };

const isFromPreview = (data: unknown): data is Exclude<PreviewMessage, PreviewUpdateMessage> =>
  typeof data === "object" && data !== null && "type" in data && (data.type === "SEKTOR_PREVIEW_READY" || data.type === "SEKTOR_SECTION_SELECT");

interface Props {
  slug: string; sections: SectionInstance[]; facts: Record<string, FactValue>; theme: ThemeTokens | null; selectedId: string | null;
  onSelect: (id: string) => void; status: ReactNode;
}
/** The real Astro page in an iframe. Its src never changes while typing; edits travel by postMessage. */
export function PreviewPane({ slug, sections, facts, theme, selectedId, onSelect, status }: Props) {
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
      if (event.origin !== location.origin || event.source !== frame.current?.contentWindow || !isFromPreview(event.data) || event.data.slug !== slug) return;
      if (event.data.type === "SEKTOR_PREVIEW_READY") { setReady(true); send(); } else onSelect(event.data.sectionId);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [slug, onSelect, send]);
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
    <section aria-label="Live preview" className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
      <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-3 py-1.5">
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
