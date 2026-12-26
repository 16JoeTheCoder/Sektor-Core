import type { AgentFocusTarget, OperatorVisibility } from "@sektor/core";
import { Brain, Check, Copy, ChevronRight, CircleDashed, CircleX, ClipboardList, LoaderCircle, Play, ShieldAlert, Zap } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { copyText } from "../lib/format";
import { cx } from "../ui/kit";
import type { PlanState, StreamMessage } from "./engine";
import { Markdown } from "./Markdown";

const seconds = (from?: number, to?: number) => (from ? Math.max(0.1, ((to ?? Date.now()) - from) / 1000) : 0);
const fmt = (s: number) => (s < 10 ? `${s.toFixed(1)}s` : `${Math.round(s)}s`);

/** Re-renders twice a second while something is live (once a second after 10 s), so timers tick without a 10 Hz loop. */
function useTick(active: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    let timer = 0;
    const started = Date.now();
    const tick = () => {
      set((n) => n + 1);
      timer = window.setTimeout(tick, Date.now() - started > 10_000 ? 1000 : 500);
    };
    timer = window.setTimeout(tick, 500);
    return () => window.clearTimeout(timer);
  }, [active]);
}

/** One-line summary of a call's arguments, like a terminal command line. */
export function argLine(args: Record<string, unknown>): string {
  return Object.entries(args).filter(([k]) => k !== "action").map(([k, v]) => {
    const value = typeof v === "string" ? v : Array.isArray(v) ? `[${v.length}]` : v && typeof v === "object" ? `{${Object.keys(v).slice(0, 3).join(", ")}${Object.keys(v).length > 3 ? ", …" : ""}}` : String(v);
    return `${k}=${value.length > 40 ? `${value.slice(0, 40)}…` : value}`;
  }).join("  ");
}

/** Field values for diffs: i18n objects show their first language, anything else as text. */
export const show = (value: unknown): string => {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && "$i18n" in (value as object)) return String(Object.values((value as { $i18n: Record<string, unknown> }).$i18n)[0] ?? "");
  return JSON.stringify(value);
};

const pretty = (text: string) => {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
};

export const ThinkingBlock = memo(function ThinkingBlock({ message, visibility }: { message: StreamMessage; visibility: OperatorVisibility }) {
  const live = !!message.pending && !message.text;
  useTick(live);
  const [open, setOpen] = useState(visibility === "high");
  useEffect(() => setOpen(visibility === "high"), [visibility]);
  if (!message.thinking) return null;
  const took = fmt(seconds(message.startedAt, message.endedAt));
  if (visibility === "low") {
    return <p className="flex items-center gap-1.5 text-xs text-dim" data-testid="thinking"><Brain size={13} aria-hidden />{live ? <span className="agent-shimmer">Thinking</span> : `Thought for ${took}`}</p>;
  }
  const tail = message.thinking.split(/(?<=[.!?])\s+/).slice(-2).join(" ");
  return (
    <div className="text-xs" data-testid="thinking">
      <button type="button" className="flex items-center gap-1.5 text-dim hover:text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Brain size={13} aria-hidden />
        {live ? <span className="agent-shimmer">Thinking {took}</span> : <span>Thought for {took}</span>}
        <ChevronRight size={12} className={cx("transition-transform", open && "rotate-90")} aria-hidden />
      </button>
      {open ? <p className="mt-1.5 border-l-2 border-line pl-3 leading-5 whitespace-pre-wrap text-soft" data-testid="thinking-full">{message.thinking}</p>
        : live && <p className="mt-1 truncate pl-5 text-dim italic">{tail}</p>}
    </div>
  );
});

export const ToolCard = memo(function ToolCard({ message, visibility, onJump }: { message: StreamMessage; visibility: OperatorVisibility; onJump: (focus: AgentFocusTarget) => void }) {
  useTick(!!message.pending);
  const [open, setOpen] = useState(false);
  const args = message.call?.args ?? {};
  const action = typeof args.action === "string" ? args.action : "";
  const took = fmt(seconds(message.startedAt, message.endedAt));
  const expanded = open || visibility === "high";
  const changed = message.diff ? Object.keys(message.diff.after as object).filter((k) => JSON.stringify((message.diff!.before as Record<string, unknown>)[k]) !== JSON.stringify((message.diff!.after as Record<string, unknown>)[k])).slice(0, 4) : [];
  return (
    <div className={cx("agent-tool", message.isError && "is-error", message.rewound && "opacity-50")} data-testid="tool-card" data-state={message.pending ? "running" : message.isError ? "error" : "done"}>
      <div className="flex min-w-0 items-center gap-2 px-3 py-2">
        <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
          {message.pending ? <LoaderCircle size={14} className="animate-spin text-accent" /> : message.isError ? <CircleX size={14} className="text-bad" /> : <Check size={14} className="text-ok" />}
        </span>
        <span className="num shrink-0 text-xs font-semibold text-ink">{message.toolName}{action && <span className="text-dim">.{action}</span>}</span>
        <span className="num min-w-0 flex-1 truncate text-2xs text-dim">{visibility === "low" ? message.focus?.label : argLine(args) || message.focus?.label}</span>
        <span className="num shrink-0 text-2xs text-dim">{took}</span>
        {message.focus && !message.pending && <button type="button" className="chip h-6 min-h-0 shrink-0 px-2 text-2xs" data-testid="jump-to-tab" onClick={() => onJump(message.focus!)}>Show</button>}
        {!message.pending && <button type="button" className="icon-btn size-6!" aria-expanded={expanded} aria-label="Show call and result" onClick={() => setOpen(!open)}><ChevronRight size={13} className={cx("transition-transform", expanded && "rotate-90")} aria-hidden /></button>}
      </div>
      {visibility !== "low" && changed.length > 0 && (
        <div className="grid gap-1 border-t border-line px-3 py-2" data-testid="tool-diff">
          {changed.map((k) => (
            <div key={k} className="num grid gap-0.5 text-2xs"><span className="text-dim">{k}</span>
              <span className="agent-del">- {show((message.diff!.before as Record<string, unknown>)[k])}</span>
              <span className="agent-add">+ {show((message.diff!.after as Record<string, unknown>)[k])}</span>
            </div>
          ))}
        </div>
      )}
      {expanded && !message.pending && (
        <div className="grid gap-2 border-t border-line p-3" data-testid="tool-detail">
          <p className="text-2xs font-semibold tracking-wide text-dim uppercase">Call</p>
          <pre className="num max-h-48 overflow-auto text-2xs whitespace-pre-wrap text-soft">{JSON.stringify(args, null, 2)}</pre>
          <p className="text-2xs font-semibold tracking-wide text-dim uppercase">Result</p>
          <pre className="num max-h-72 overflow-auto text-2xs whitespace-pre-wrap text-soft">{pretty(message.text)}</pre>
        </div>
      )}
    </div>
  );
});

export const AssistantBlock = memo(function AssistantBlock({ message, visibility }: { message: StreamMessage; visibility: OperatorVisibility }) {
  const streaming = !!message.pending;
  const hideWhileStreaming = visibility === "low" && streaming;
  return (
    <div className={cx("agent-turn grid gap-2", message.rewound && "opacity-50")} data-testid="assistant-block">
      <ThinkingBlock message={message} visibility={visibility} />
      {message.text && !hideWhileStreaming && <div className={cx("text-[0.9rem] leading-7 text-ink", message.rewound && "line-through")}><Markdown text={message.text} streaming={streaming && visibility !== "low"} /></div>}
      {hideWhileStreaming && message.text && <span className="agent-shimmer text-xs">Writing</span>}
      {streaming && !message.text && !message.thinking && <span className="agent-shimmer text-xs">Working</span>}
      {!streaming && message.text && !message.toolCalls?.length && <button type="button" className="justify-self-start text-2xs text-dim hover:text-ink" aria-label="Copy reply" onClick={() => void copyText(message.text)}><Copy size={12} className="mr-1 inline" aria-hidden />Copy</button>}
    </div>
  );
});

const RISK_TONE: Record<string, string> = { read: "text-dim", write: "text-warn", destructive: "text-bad" };

/** The Plan mode proposal: every step, its target, reason, risk and field-level before/after, approved as a whole. */
export function PlanCard({ state, running, onApprove, onReject }: { state: PlanState; running: boolean; onApprove: (skipped: number[], bypass: boolean) => void; onReject: (feedback: string) => void }) {
  const [skipped, setSkipped] = useState<number[]>(state.skipped);
  const [feedback, setFeedback] = useState("");
  const { plan, status } = state;
  const writes = plan.steps.filter((s, i) => !skipped.includes(i) && s.risk && s.risk !== "read").length;
  const pending = status === "pending";
  return (
    <section className="agent-plan" aria-label="Proposed plan" data-testid="plan-card" data-status={status}>
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <ClipboardList size={16} className="text-accent" aria-hidden />
        <p className="font-display text-sm font-semibold">Plan · {plan.steps.length} steps</p>
        <span className="num text-2xs text-dim">{writes} write{writes === 1 ? "" : "s"} · {plan.affected.length} affected</span>
        <span className={cx("ml-auto chip h-6 min-h-0 px-2 text-2xs", status === "done" && "text-ok", status === "rejected" && "text-dim line-through")} data-testid="plan-status">
          {status === "pending" ? "Waiting for you" : status === "running" ? "Running" : status === "done" ? "Done" : "Rejected"}
        </span>
      </header>
      {plan.summary && <p className="px-4 pt-3 text-[0.85rem] leading-6 text-soft">{plan.summary}</p>}
      <ol className="grid gap-2 p-4">
        {plan.steps.map((step, i) => {
          const done = state.done.includes(i);
          const skip = skipped.includes(i);
          const current = status === "running" && !done && !skip && plan.steps.findIndex((_, j) => !state.done.includes(j) && !skipped.includes(j)) === i;
          return (
            <li key={i} className={cx("agent-step", skip && "opacity-45", current && "is-current")} data-testid="plan-step">
              <div className="flex items-start gap-2.5">
                {pending ? (
                  <input type="checkbox" className="mt-1 size-4 accent-[var(--adm-accent)]" checked={!skip} aria-label={`Include step ${i + 1}`} onChange={() => setSkipped(skip ? skipped.filter((n) => n !== i) : [...skipped, i])} />
                ) : (
                  <span className="mt-0.5 grid size-5 shrink-0 place-items-center" aria-hidden>{done ? <Check size={15} className="text-ok" /> : current ? <LoaderCircle size={14} className="animate-spin text-accent" /> : <CircleDashed size={14} className="text-dim" />}</span>
                )}
                <div className="grid min-w-0 flex-1 gap-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium text-ink"><span className="num text-dim">{i + 1}</span>{step.title}
                    {step.tool && <span className="num text-2xs text-dim">{step.tool}{step.action ? `.${step.action}` : ""}</span>}
                    {step.risk && <span className={cx("num text-2xs uppercase", RISK_TONE[step.risk] ?? "text-dim")}>{step.risk}</span>}
                  </p>
                  {(step.target || step.why) && <p className="text-xs text-soft">{step.target && <span className="num text-ink">{step.target}</span>}{step.target && step.why ? " · " : ""}{step.why}</p>}
                  {step.changes && step.changes.length > 0 && (
                    <div className="grid gap-1 pt-1" data-testid="plan-change">
                      {step.changes.map((change, n) => (
                        <div key={n} className="num grid gap-0.5 text-2xs">
                          <span className="text-dim">{change.field}</span>
                          {change.before && <span className="agent-del">- {change.before}</span>}
                          {change.after && <span className="agent-add">+ {change.after}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {(plan.affected.length > 0 || plan.questions.length > 0) && (
        <div className="grid gap-2 border-t border-line px-4 py-3 text-xs">
          {plan.affected.length > 0 && <p className="flex flex-wrap items-center gap-1.5"><span className="text-dim">Touches</span>{plan.affected.map((a) => <span key={a} className="chip num h-6 min-h-0 px-2 text-2xs">{a}</span>)}</p>}
          {plan.questions.map((q) => <p key={q} className="flex gap-1.5 text-warn"><ShieldAlert size={13} className="mt-0.5 shrink-0" aria-hidden />{q}</p>)}
        </div>
      )}
      {pending && (
        <footer className="grid gap-2 border-t border-line p-4">
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={running || skipped.length === plan.steps.length} onClick={() => onApprove(skipped, false)} data-testid="plan-approve"><Play size={14} aria-hidden />Approve &amp; run</button>
            <button type="button" className="btn btn-plain btn-sm" disabled={running || skipped.length === plan.steps.length} onClick={() => onApprove(skipped, true)} data-testid="plan-approve-bypass"><Zap size={14} aria-hidden />Run in Bypass</button>
          </div>
          <div className="flex gap-2">
            <input className="input h-8 min-h-0 flex-1 text-xs" placeholder="Or say what to change and I will revise it" value={feedback} onChange={(e) => setFeedback(e.target.value)} aria-label="Plan feedback" data-testid="plan-feedback" onKeyDown={(e) => { if (e.key === "Enter" && feedback.trim()) onReject(feedback); }} />
            <button type="button" className="btn btn-ghost btn-sm" disabled={running} onClick={() => onReject(feedback)} data-testid="plan-reject">{feedback.trim() ? "Revise" : "Reject"}</button>
          </div>
        </footer>
      )}
    </section>
  );
}

/** Slow code field behind the chat: muted glyphs, with an accent glow drifting through the same text. */
const CODE = [
  "await cms_patch({ slug: \"home\", ops, _rev })", "const brief = site_brief({ level: 0 }) // 374 tok", "sections.add({ type: \"hero-core\", after: \"marquee\" })",
  "stock.adjust({ sku: \"TRK-90\", delta: +24 })", "seo.audit() → score 92, 3 fixes", "blog.create({ slug, body: md, tags })", "export default { fetch: app.fetch }",
  "D1 ▸ sektor_pages ▸ draft_sections", "R2.put(`media/${id}.avif`, bytes)", "verify({ scope: \"site\" }) ✓", "plan.propose({ steps, affected })",
  "redirect 301 /old → /new", "KV.get(\"brief:L0\")", "i18n.set(\"id\", \"Situs Anda, satu Worker.\")", "repo_code.commit({ target: \"branch\" })",
  "theme.tokens.accent = oklch(64% .2 33)", "sectors.install(\"product-catalogue\")", "checkpoint.rewind(turnId)", "<script type=\"application/ld+json\">",
];
const FIELD = Array.from({ length: 64 }, (_, i) => CODE[(i * 7) % CODE.length]).join("\n");
export function CodeBackdrop() {
  return (
    <div className="agent-bg" aria-hidden>
      <pre className="agent-glyphs">{FIELD}{"\n"}{FIELD}</pre>
      <pre className="agent-glyphs is-hot">{FIELD}{"\n"}{FIELD}</pre>
    </div>
  );
}
