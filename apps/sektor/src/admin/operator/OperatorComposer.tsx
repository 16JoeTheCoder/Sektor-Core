import type { LlmProfileInfo, OperatorMode, SlashPlaybook } from "@sektor/core";
import { ArrowUp, CircleStop, ClipboardList, Crosshair, ImagePlus, ScanSearch, ShieldCheck, X, Zap } from "lucide-react";
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { cx } from "../ui/kit";

export const MODE_LABEL: Record<OperatorMode, string> = { plan: "Plan", manual: "Manual", auto: "Auto", bypass: "Bypass" };
export const MODE_HINT: Record<OperatorMode, string> = {
  plan: "Reads only, then proposes a full plan you approve",
  manual: "Every write waits for you",
  auto: "Writes run, publishing and deleting wait for you",
  bypass: "Everything runs without asking. Protected paths stay locked",
};
const MODES = [
  { mode: "plan" as const, icon: ClipboardList },
  { mode: "auto" as const, icon: ShieldCheck },
  { mode: "bypass" as const, icon: Zap },
];

export interface ComposerHandle { set: (text: string) => void; insert: (text: string, separator?: string) => void; focus: () => void }
/** `${profileId}::${model}` */
export const modelKey = (profileId: string, model: string) => `${profileId}::${model}`;

export interface ComposerProps {
  mode: OperatorMode;
  running: boolean;
  profiles: LlmProfileInfo[];
  selectedModel: string;
  onSelectModel: (key: string) => void;
  locales: { code: string }[];
  locale: string;
  onLocale: (code: string) => void;
  target: string | null;
  onClearTarget: () => void;
  onPickTarget: (ref: string) => void;
  busyLabel: string | null;
  usage: string;
  mentionables: string[];
  playbooks: SlashPlaybook[];
  targeting: boolean;
  onTargeting: () => void;
  onInspect: () => void;
  onAttach: (file: File) => Promise<string | null>;
  onSubmit: (text: string) => void;
  onSetMode: (mode: OperatorMode) => void;
  onCycleMode: () => void;
  onStop: () => void;
  initialText?: string;
}

const AUTO_SIZE = typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content");

/**
 * The composer owns its own text, so typing never re-renders the message list, the session rail or the Live stage.
 * Height comes from CSS `field-sizing: content`; browsers without it get one rAF-throttled measure per frame.
 */
export const OperatorComposer = memo(forwardRef<ComposerHandle, ComposerProps>(function OperatorComposer(props, ref) {
  const { mode, running, profiles, selectedModel, onSelectModel, locales, locale, onLocale, target, onClearTarget, onPickTarget, busyLabel, usage,
    mentionables, playbooks, targeting, onTargeting, onInspect, onAttach, onSubmit, onSetMode, onCycleMode, onStop, initialText = "" } = props;
  const [text, setText] = useState(initialText);
  const [mention, setMention] = useState<string[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const frame = useRef(0);

  const resize = useCallback(() => {
    if (AUTO_SIZE || frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const el = input.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useImperativeHandle(ref, () => ({
    set: (value) => { setText(value); resize(); },
    insert: (value, separator = " ") => { setText((t) => `${t}${t && !t.endsWith(separator) ? separator : ""}${value}`); resize(); },
    focus: () => requestAnimationFrame(() => input.current?.focus()),
  }), [resize]);

  const onType = (value: string) => {
    setText(value);
    resize();
    const word = /(?:^|\s)([@/][\w:./#-]*)$/.exec(value)?.[1] ?? "";
    if (word.startsWith("@")) setMention(mentionables.filter((m) => m.startsWith(word)).slice(0, 6));
    else if (word.startsWith("/")) setMention(playbooks.map((p) => `/${p.command}`).filter((c) => c.startsWith(word)).slice(0, 6));
    else if (mention.length) setMention([]);
  };
  const complete = (token: string) => {
    const playbook = token.startsWith("/") ? playbooks.find((p) => `/${p.command}` === token) : undefined;
    if (playbook) { setText(playbook.prompt); onSetMode(playbook.mode); }
    else { setText((t) => t.replace(/([@/][\w:./#-]*)$/, `${token} `)); if (token.startsWith("@")) onPickTarget(token); }
    setMention([]);
    input.current?.focus();
  };
  const submit = () => {
    const value = text.trim();
    if (!value || running) return;
    setText("");
    setMention([]);
    onSubmit(value);
  };
  const attach = async (file: File) => {
    const ref = await onAttach(file);
    if (ref) setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}${ref} `);
  };

  return (
    <div className="relative z-10 px-3 pb-3" data-testid="composer" onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void attach(f); }}>
      <div className={cx("agent-composer mx-auto w-full max-w-[46rem]", mode === "bypass" && "is-bypass", mode === "plan" && "is-plan")}>
        {(target || busyLabel) && (
          <div className="flex items-center gap-1.5 px-3 pt-2.5">
            {target && <><span className="chip num border-accent text-2xs text-ink" data-testid="composer-target">{target}</span><button type="button" className="icon-btn size-6!" aria-label="Clear target" onClick={onClearTarget}><X size={12} aria-hidden /></button></>}
            {busyLabel && <span className="num ml-auto truncate text-2xs text-dim agent-shimmer">{busyLabel}</span>}
          </div>
        )}
        <div className="relative">
          {mention.length > 0 && (
            <ul className="absolute bottom-full left-2 z-20 mb-1 grid w-72 gap-0.5 rounded-[var(--adm-r)] border border-edge bg-card p-1 shadow-lg" role="listbox" data-testid="mention-list">
              {mention.map((m) => <li key={m}><button type="button" role="option" aria-selected={false} className="num w-full rounded px-2 py-1.5 text-left text-xs hover:bg-raised" onClick={() => complete(m)}>{m}</button></li>)}
            </ul>
          )}
          <textarea ref={input} value={text} rows={1} data-testid="composer-input" aria-label="Message the Agent" placeholder={mode === "plan" ? "Describe the change. I will read, then propose a plan." : "Ask anything, @ to target, / for a playbook"}
            onChange={(e) => onType(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Tab" && e.shiftKey) { e.preventDefault(); onCycleMode(); return; }
              if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (mention[0]) complete(mention[0]); else submit(); }
              if (e.key === "Escape") { if (mention.length) setMention([]); else if (running) onStop(); }
            }}
            className="agent-input block max-h-60 min-h-12 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[0.92rem] leading-6 text-ink outline-none placeholder:text-dim" />
        </div>
        <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-2.5">
          <div role="radiogroup" aria-label="Permission mode" className="inline-flex rounded-full border border-line bg-well p-0.5" data-testid="mode-pill" title="Shift+Tab to switch">
            {MODES.map(({ mode: m, icon: Icon }) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} title={MODE_HINT[m]} data-testid={`mode-${m}`} onClick={() => onSetMode(m)}
                className={cx("inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-2xs font-semibold", mode === m ? (m === "bypass" ? "bg-[var(--adm-danger)] text-white" : "bg-accent text-accent-ink") : "text-dim hover:text-ink")}>
                <Icon size={12} aria-hidden />{MODE_LABEL[m]}
              </button>
            ))}
          </div>
          <select className="input h-7 min-h-0 w-auto max-w-52 rounded-full py-0 pr-7 text-2xs" aria-label="Model" data-testid="model-switcher" value={selectedModel} onChange={(e) => onSelectModel(e.target.value)}>
            {profiles.length === 0 && <option value="">No provider yet</option>}
            {profiles.map((p) => (
              <optgroup key={p.id} label={p.name}>
                {p.enabledModels.map((model) => <option key={model} value={modelKey(p.id, model)}>{model}{model === p.defaultModel ? " (default)" : ""}</option>)}
              </optgroup>
            ))}
          </select>
          {locales.length > 1 && (
            <span className="inline-flex rounded-full border border-line p-0.5" role="radiogroup" aria-label="Reply language">
              {locales.map((l) => <button key={l.code} type="button" role="radio" aria-checked={locale === l.code} onClick={() => onLocale(l.code)} className={cx("rounded-full px-2 py-0.5 text-2xs font-semibold uppercase", locale === l.code ? "bg-accent text-accent-ink" : "text-soft")}>{l.code}</button>)}
            </span>
          )}
          <button type="button" className="icon-btn size-7!" aria-label="Click to target" aria-pressed={targeting} data-testid="target-crosshair" onClick={onTargeting}><Crosshair size={14} aria-hidden /></button>
          <button type="button" className="icon-btn size-7!" aria-label="Inspect viewport" title="Inspect the live preview viewport" data-testid="inspect-viewport" onClick={onInspect}><ScanSearch size={14} aria-hidden /></button>
          <label className="icon-btn size-7! cursor-pointer" aria-label="Attach an image"><ImagePlus size={14} aria-hidden /><input type="file" accept="image/*" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void attach(f); e.target.value = ""; }} /></label>
          <span className="num ml-auto text-2xs text-dim" data-testid="usage">{usage}</span>
          {running
            ? <button type="button" className="agent-send is-stop ml-auto shrink-0" aria-label="Stop" onClick={onStop} data-testid="stop"><CircleStop size={16} aria-hidden /></button>
            : <button type="button" className="agent-send ml-auto shrink-0" aria-label="Send" onClick={submit} disabled={!text.trim()} data-testid="send"><ArrowUp size={16} aria-hidden /></button>}
        </div>
      </div>
      <p className="mx-auto mt-1.5 max-w-[46rem] px-2 text-center text-2xs text-dim">{profiles.length === 0 ? "Add a provider in Settings, AI Providers, then pick its models here." : `${MODE_LABEL[mode]}: ${MODE_HINT[mode]}. Every turn can be rewound.`}</p>
      <p className="sr-only" aria-live="polite">{`Mode ${MODE_LABEL[mode]}`}</p>
    </div>
  );
}));
