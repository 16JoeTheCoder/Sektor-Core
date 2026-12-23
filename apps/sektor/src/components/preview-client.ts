import {
  PREVIEW_PARAM,
  type PreviewReadyMessage,
  type PreviewUpdateMessage,
  type SectionSelectMessage,
} from "@sektor/core";
import { themeVars } from "./theme-vars";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isUpdate = (data: unknown): data is PreviewUpdateMessage =>
  isRecord(data) &&
  data.type === "SEKTOR_PREVIEW_UPDATE" &&
  typeof data.slug === "string" &&
  Array.isArray(data.sections) &&
  isRecord(data.facts);

/** Minimal live-preview bridge for the starter hero schema. Keeps zero JS on non-preview pages. */
export function startPreview(): void {
  const host = document.querySelector<HTMLElement>("sektor-preview");
  const main = document.querySelector<HTMLElement>("main[data-sections]");
  const slug = host?.dataset.slug;
  if (!host || !main || !slug || window.parent === window) return;

  let selected: string | null = null;
  let latest: PreviewUpdateMessage | null = null;
  let rendered = "";
  let timer = 0;
  let request: AbortController | null = null;

  const section = (id: string) => main.querySelector<HTMLElement>(`:scope > [data-section-id="${CSS.escape(id)}"]`);
  const post = (message: SectionSelectMessage | PreviewReadyMessage) => window.parent.postMessage(message, location.origin);

  function select(id: string | null, scroll: boolean): void {
    selected = id;
    for (const element of main!.querySelectorAll("[data-selected]")) element.removeAttribute("data-selected");
    const target = id ? section(id) : null;
    if (!target) return;
    target.setAttribute("data-selected", "");
    if (scroll) target.scrollIntoView({ block: "start", behavior: "auto" });
  }

  async function render(message: PreviewUpdateMessage): Promise<void> {
    if (message.theme) {
      for (const [name, value] of Object.entries(themeVars(message.theme))) {
        document.documentElement.style.setProperty(name, value);
      }
    }
    if (message.selectedId !== undefined && message.selectedId !== selected) select(message.selectedId, true);
    const payload = JSON.stringify({ sections: message.sections, facts: message.facts });
    if (payload === rendered) return;
    request?.abort();
    const controller = new AbortController();
    request = controller;
    try {
      const response = await fetch(`/preview/${encodeURIComponent(slug!)}`, {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: payload,
      });
      if (!response.ok || controller.signal.aborted) return;
      main!.innerHTML = await response.text();
      rendered = payload;
      select(selected, false);
    } catch {
      // Aborted or offline; the next update retries.
    }
  }

  function update(message: PreviewUpdateMessage): void {
    latest = message;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      if (latest) void render(latest);
    }, 60);
  }

  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (event.origin !== location.origin || event.source !== window.parent) return;
    if (isUpdate(event.data) && event.data.slug === slug) update(event.data);
  });

  document.addEventListener(
    "click",
    (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest("a, button, summary")) event.preventDefault();
      const id = target.closest<HTMLElement>("[data-section-id]")?.dataset.sectionId;
      if (!id) return;
      select(id, false);
      post({ type: "SEKTOR_SECTION_SELECT", slug, sectionId: id });
    },
    true,
  );

  document.documentElement.dataset.preview = PREVIEW_PARAM;
  post({ type: "SEKTOR_PREVIEW_READY", slug });
}
