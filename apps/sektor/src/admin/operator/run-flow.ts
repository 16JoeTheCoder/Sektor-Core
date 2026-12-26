/**
 * v2.4.0 preview_inspect.run_flow: the agent's interactive test. Loads the page's draft preview in a hidden same-origin
 * frame at the viewport it asks for (390 x 844 for a phone), runs up to 20 steps and reports each one. It can only
 * reach this site's preview; form submits are blocked so a test never files a real lead.
 */
import { PREVIEW_PARAM } from "@sektor/core";
import { pageUrl } from "../lib/format";

export interface FlowStep { do: "tap" | "type" | "scroll" | "wait" | "assertText" | "assertNoOverflow"; selector?: string; text?: string; ms?: number; y?: number }
export interface FlowResult { viewport: { w: number; h: number }; steps: { i: number; do: string; ok: boolean; detail: string }[]; passed: boolean; overflowX: number }

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runFlow(slug: string, viewport: { w?: number; h?: number } | undefined, rawSteps: unknown): Promise<FlowResult> {
  const w = Math.min(1920, Math.max(320, Number(viewport?.w) || 390));
  const h = Math.min(1600, Math.max(480, Number(viewport?.h) || 844));
  const steps = (Array.isArray(rawSteps) ? rawSteps : []).slice(0, 20) as FlowStep[];
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${w}px;height:${h}px;border:0;visibility:hidden`;
  frame.src = `${pageUrl(slug)}?${PREVIEW_PARAM}=1`;
  const results: FlowResult["steps"] = [];
  try {
    const loaded = new Promise((r) => frame.addEventListener("load", r, { once: true }));
    document.body.append(frame);
    await Promise.race([loaded, pause(10_000)]);
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    if (!doc || !win) throw new Error("The preview did not load.");
    doc.addEventListener("submit", (e) => e.preventDefault(), true);
    const deadline = Date.now() + 15_000;
    for (const [i, step] of steps.entries()) {
      if (Date.now() > deadline) { results.push({ i, do: step.do, ok: false, detail: "Flow ran past 15 s." }); break; }
      const el = step.selector ? doc.querySelector<HTMLElement>(step.selector) : null;
      const need = () => { if (!el) throw new Error(`No element matches ${step.selector ?? "(no selector)"}.`); return el; };
      try {
        switch (step.do) {
          case "tap": {
            const target = need();
            const box = target.getBoundingClientRect();
            if (box.width < 1 || box.height < 1) throw new Error("The element is not visible.");
            const small = box.width < 44 || box.height < 44;
            target.scrollIntoView({ block: "center" });
            target.click();
            results.push({ i, do: step.do, ok: true, detail: small ? `Tapped, but the target is ${Math.round(box.width)}x${Math.round(box.height)} px (under 44).` : "Tapped." });
            break;
          }
          case "type": {
            const field = need() as HTMLInputElement;
            field.focus();
            field.value = String(step.text ?? "");
            field.dispatchEvent(new Event("input", { bubbles: true }));
            results.push({ i, do: step.do, ok: true, detail: `Typed ${String(step.text ?? "").length} characters.` });
            break;
          }
          case "scroll": win.scrollTo(0, Number(step.y) || 0); results.push({ i, do: step.do, ok: true, detail: `scrollY ${Math.round(win.scrollY)}` }); break;
          case "wait": await pause(Math.min(2000, Number(step.ms) || 300)); results.push({ i, do: step.do, ok: true, detail: "Waited." }); break;
          case "assertText": {
            const scope = el ?? doc.body;
            const found = (scope.textContent ?? "").includes(String(step.text ?? ""));
            results.push({ i, do: step.do, ok: found, detail: found ? "Text found." : `"${step.text}" is not on the page.` });
            break;
          }
          case "assertNoOverflow": {
            const over = doc.documentElement.scrollWidth - doc.documentElement.clientWidth;
            results.push({ i, do: step.do, ok: over <= 1, detail: over <= 1 ? "No sideways scroll." : `${over} px wider than the screen.` });
            break;
          }
          default: results.push({ i, do: String(step.do), ok: false, detail: "Unknown step." });
        }
      } catch (error) {
        results.push({ i, do: step.do, ok: false, detail: error instanceof Error ? error.message : "Step failed." });
      }
    }
    const overflowX = Math.max(0, doc.documentElement.scrollWidth - doc.documentElement.clientWidth);
    return { viewport: { w, h }, steps: results, passed: results.every((r) => r.ok), overflowX };
  } finally {
    frame.remove();
  }
}
