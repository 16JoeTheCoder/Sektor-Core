import { useEffect, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";
import { confirmDialog } from "./dialog";

/** Small History API router. Entries carry an index so a guarded back or forward can be undone. */
const CHANGE = "sektor:navigate";
let index = 0;
let guard: (() => boolean) | null = null;
let ignorePop = false;
let started = false;

const readIndex = (): number => {
  const state: unknown = history.state;
  return typeof state === "object" && state !== null && "idx" in state && typeof state.idx === "number" ? state.idx : 0;
};
const emit = () => window.dispatchEvent(new Event(CHANGE));
const askToLeave = () => confirmDialog({ title: "Leave without saving?", body: "Your changes on this screen have not been saved.", confirmLabel: "Leave", tone: "danger" });

function start(): void {
  if (started) return;
  started = true;
  index = readIndex();
  history.replaceState({ idx: index }, "");
  window.addEventListener("popstate", () => {
    if (ignorePop) { ignorePop = false; return; }
    const next = readIndex();
    const delta = next - index;
    if (guard?.() && delta !== 0) {
      ignorePop = true;
      history.go(-delta);
      void askToLeave().then((leave) => {
        if (!leave) return;
        guard = null;
        history.go(delta);
      });
      return;
    }
    index = next;
    emit();
  });
}

export async function navigate(to: string, options: { replace?: boolean; force?: boolean } = {}): Promise<void> {
  start();
  if (to === location.pathname + location.search) return;
  const samePath = new URL(to, location.origin).pathname === location.pathname;
  if (!options.force && !samePath && guard?.()) {
    if (!(await askToLeave())) return;
    guard = null;
  }
  if (options.replace) history.replaceState({ idx: index }, "", to);
  else {
    index += 1;
    history.pushState({ idx: index }, "", to);
  }
  emit();
  if (!samePath) window.scrollTo(0, 0);
}

function subscribe(onChange: () => void): () => void {
  start();
  window.addEventListener(CHANGE, onChange);
  return () => window.removeEventListener(CHANGE, onChange);
}

export interface Route { path: string; segments: string[]; query: URLSearchParams }
export function useRoute(): Route {
  const href = useSyncExternalStore(subscribe, () => location.pathname + location.search);
  const url = new URL(href, location.origin);
  return { path: url.pathname, segments: url.pathname.split("/").filter(Boolean).slice(1).map(decodeURIComponent), query: url.searchParams };
}

/** Warns before leaving while `dirty` is true: in-app links, back and forward, and closing the tab. */
export function useUnsavedGuard(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    const check = () => true;
    guard = check;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      if (guard === check) guard = null;
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [dirty]);
}

export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const handle = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void navigate(href);
  };
  return <a href={href} onClick={handle} {...rest} />;
}
