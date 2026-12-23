import { Check, CircleAlert, CircleCheck, CircleX, Copy, LoaderCircle, Search, TriangleAlert, X, type LucideIcon } from "lucide-react";
import type { PolicyCheck } from "@sektor/core";
import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { copyText } from "../lib/format";

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

/* Buttons */
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { variant?: "primary" | "plain" | "ghost" | "danger"; size?: "md" | "sm"; busy?: boolean; icon?: LucideIcon; testId?: string }
export function Button({ variant = "plain", size = "md", busy = false, icon: Icon, testId, className, children, disabled, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} className={cx("btn", `btn-${variant}`, size === "sm" && "btn-sm", className)} disabled={disabled || busy} aria-busy={busy || undefined} data-testid={testId} {...rest}>
      {busy ? <LoaderCircle size={16} className="animate-spin" aria-hidden /> : Icon ? <Icon size={16} strokeWidth={2} aria-hidden /> : null}
      {children}
    </button>
  );
}
interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> { label: string; icon: LucideIcon; testId?: string }
export function IconButton({ label, icon: Icon, testId, className, type = "button", ...rest }: IconButtonProps) {
  return <button type={type} aria-label={label} title={label} data-testid={testId} className={cx("icon-btn", className)} {...rest}><Icon size={17} strokeWidth={1.9} aria-hidden /></button>;
}
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 1600);
    return () => window.clearTimeout(timer);
  }, [done]);
  return <Button size="sm" icon={done ? Check : Copy} onClick={() => void copyText(text).then(setDone)}>{done ? "Copied" : label}</Button>;
}

/* Status */
export type Tone = "ok" | "warn" | "bad" | "info" | "plain";
export function Badge({ tone = "plain", children, icon: Icon }: { tone?: Tone; children: ReactNode; icon?: LucideIcon }) {
  return <span className={cx("badge", tone !== "plain" && `badge-${tone}`)}>{Icon && <Icon size={12} strokeWidth={2.25} aria-hidden />}{children}</span>;
}
export const StatusBadge = ({ status, pending = false }: { status: "draft" | "published"; pending?: boolean }) =>
  status === "draft" ? <Badge>Draft</Badge> : pending ? <Badge tone="info">Edited</Badge> : <Badge tone="ok" icon={Check}>Live</Badge>;
export const scoreTone = (score: number): "ok" | "warn" => (score >= 85 ? "ok" : "warn");

export function Ring({ value, size = 44, stroke = 4, label, children, color }: { value: number; size?: number; stroke?: number; label: string; children?: ReactNode; color?: string }) {
  const radius = (size - stroke) / 2;
  const length = 2 * Math.PI * radius;
  const clamped = Math.min(100, Math.max(0, value));
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="var(--adm-border)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={color ?? (scoreTone(clamped) === "ok" ? "var(--adm-success)" : "var(--adm-warning)")} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={length} strokeDashoffset={length * (1 - clamped / 100)} style={{ transition: "stroke-dashoffset .6s cubic-bezier(.25,1,.5,1)" }} />
      </svg>
      <span className="num absolute inset-0 grid place-items-center text-xs font-semibold" aria-hidden>{children ?? Math.round(clamped)}</span>
    </span>
  );
}

const CHECK_ICON = { pass: CircleCheck, warn: TriangleAlert, fail: CircleX } as const;
const CHECK_COLOR = { pass: "text-ok", warn: "text-warn", fail: "text-bad" } as const;
const CHECK_WORD = { pass: "Passed", warn: "Warning", fail: "Must fix" } as const;
export function CheckList({ checks, onOpen }: { checks: PolicyCheck[]; onOpen?: (check: PolicyCheck) => void }) {
  return (
    <ul className="divide-y divide-line/60">
      {checks.map((check, i) => {
        const Icon = CHECK_ICON[check.status];
        return (
          <li key={`${check.id}-${i}`} className="flex items-start gap-3 py-2.5">
            <Icon size={17} className={cx("mt-0.5 shrink-0", CHECK_COLOR[check.status])} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-[0.8125rem] font-medium">{check.label}<span className="sr-only">: {CHECK_WORD[check.status]}</span></p>
              <p className="text-xs text-soft">{check.detail}</p>
            </div>
            <span className="num shrink-0 text-xs text-dim">{Math.round(check.earned)}/{check.weight}</span>
            {onOpen && check.path && check.status !== "pass" && <Button size="sm" variant="ghost" onClick={() => onOpen(check)}>Show field</Button>}
          </li>
        );
      })}
    </ul>
  );
}

/* Overlays. Native <dialog> gives focus trapping, inert background and Escape. */
function useDialog(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || node.open) return;
    node.showModal();
    // Start on the first control of the form; dialogs without one keep the browser's choice.
    node.querySelector<HTMLElement>("[data-dialog-body] :is(input:not([type=file], [type=color]), select, textarea):not(:disabled)")?.focus();
    return () => node.close();
  }, []);
  const props = {
    ref,
    onCancel: (event: { preventDefault: () => void; target: EventTarget; currentTarget: EventTarget }) => { if (event.target !== event.currentTarget) return; event.preventDefault(); onClose(); },
    onMouseDown: (event: { target: EventTarget; currentTarget: EventTarget }) => { if (event.target === event.currentTarget) onClose(); },
  };
  return props;
}
interface OverlayProps { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; testId?: string; width?: string; description?: string }
export function Modal({ title, onClose, children, footer, testId, width = "32rem", description }: OverlayProps) {
  const id = useId();
  return (
    <dialog {...useDialog(onClose)} aria-labelledby={id} data-testid={testId} style={{ "--w": width, boxShadow: "var(--adm-shadow-pop)" } as CSSProperties}
      className="anim-rise m-auto max-h-[calc(100dvh-2rem)] w-[min(var(--w),calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-xl border border-line bg-card p-0 text-ink">
      <div className="flex max-h-[calc(100dvh-2rem)] flex-col">
        <header className="flex items-start gap-4 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id={id} className="font-display text-lg leading-6 font-semibold tracking-tight">{title}</h2>
            {description && <p className="mt-1 text-[0.8125rem] text-soft">{description}</p>}
          </div>
          <IconButton label="Close" icon={X} onClick={onClose} className="-mr-1.5 -mt-1" />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5" data-dialog-body>{children}</div>
        {footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3.5">{footer}</footer>}
      </div>
    </dialog>
  );
}
export function SlideOver({ title, onClose, children, footer, testId, width = "27rem" }: OverlayProps) {
  const id = useId();
  return (
    <dialog {...useDialog(onClose)} aria-labelledby={id} data-testid={testId} style={{ "--w": width, boxShadow: "var(--adm-shadow-pop)" } as CSSProperties}
      className="anim-left my-0 mr-0 ml-auto h-dvh max-h-none w-[min(var(--w),100vw)] max-w-none overflow-hidden border-0 border-l border-line bg-card p-0 text-ink">
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-4 border-b border-line px-5 py-3.5">
          <h2 id={id} className="min-w-0 flex-1 truncate font-display text-base font-semibold tracking-tight">{title}</h2>
          <IconButton label="Close" icon={X} onClick={onClose} className="-mr-1.5" />
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-5">{children}</div>
        {footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3.5">{footer}</footer>}
      </div>
    </dialog>
  );
}

/* Layout helpers */
export function PageHeader({ title, detail, children }: { title: string; detail?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        <h1 className="font-display text-[1.75rem] leading-9 font-semibold tracking-[-0.03em]">{title}</h1>
        {detail && <p className="mt-0.5 text-sm text-soft">{detail}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}
export function Panel({ title, action, children, className, testId, note }: { title: string; action?: ReactNode; note?: ReactNode; children: ReactNode; className?: string; testId?: string }) {
  return (
    <section className={cx("card flex min-w-0 flex-col p-5", className)} data-testid={testId}>
      <header className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="flex flex-wrap items-center gap-2 font-display text-base font-semibold tracking-tight">{title}{note}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}
export function Empty({ icon: Icon, title, body, children }: { icon: LucideIcon; title: string; body?: string; children?: ReactNode }) {
  return (
    <div className="grid place-items-center gap-3 rounded-xl border border-dashed border-edge/70 px-6 py-14 text-center">
      <Icon size={26} strokeWidth={1.5} className="text-dim" aria-hidden />
      <div><p className="font-medium">{title}</p>{body && <p className="mt-1 max-w-sm text-[0.8125rem] text-soft">{body}</p>}</div>
      {children}
    </div>
  );
}
export function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="card flex flex-wrap items-center gap-4 p-5">
      <CircleAlert size={20} className="text-warn" aria-hidden />
      <p className="min-w-0 flex-1">{message}</p>
      <Button onClick={onRetry}>Try again</Button>
    </div>
  );
}
export const Skeleton = ({ className }: { className: string }) => <div className={cx("skeleton", className)} aria-hidden />;
export function SkeletonGrid({ count = 6, className = "h-56" }: { count?: number; className?: string }) {
  return <div role="status" className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"><span className="sr-only">Loading</span>{Array.from({ length: count }, (_, i) => <Skeleton key={i} className={className} />)}</div>;
}

/* Choices */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string; icon?: LucideIcon; testId?: string; iconOnly?: boolean }[]; onChange: (value: T) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="inline-flex shrink-0 rounded-lg border border-line bg-well p-0.5">
      {options.map(({ value: option, label: text, icon: Icon, testId, iconOnly }) => (
        <button key={option} type="button" aria-pressed={value === option} aria-label={iconOnly ? text : undefined} title={iconOnly ? text : undefined} data-testid={testId} onClick={() => onChange(option)}
          className={cx("inline-flex min-h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors pointer-coarse:min-h-9", value === option ? "bg-accent text-accent-ink" : "text-dim hover:text-ink")}>
          {Icon && <Icon size={15} aria-hidden />}{!iconOnly && text}
        </button>
      ))}
    </div>
  );
}
export function Field({ label, hint, error, children, id, trailing }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; id?: string; trailing?: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <div className="flex min-h-5 items-center justify-between gap-2"><label className="label" htmlFor={id}>{label}</label>{trailing}</div>
      {children}
      {error ? <p className="flex items-center gap-1.5 text-xs text-warn" role="alert"><TriangleAlert size={13} aria-hidden />{error}</p> : hint ? <p className="text-xs text-dim">{hint}</p> : null}
    </div>
  );
}
export function SearchInput({ value, onChange, label, className }: { value: string; onChange: (value: string) => void; label: string; className?: string }) {
  return (
    <div className={cx("relative min-w-0", className)}>
      <Search size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-dim" aria-hidden />
      <input type="search" className="input pl-9" value={value} placeholder={label} aria-label={label} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}
export function Range({ value, min, max, step = 1, onChange, label, testId, id, className }: { value: number; min: number; max: number; step?: number; onChange: (value: number) => void; label: string; testId?: string; id?: string; className?: string }) {
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return <input id={id} type="range" className={cx("range", className)} aria-label={label} data-testid={testId} value={value} min={min} max={max} step={step} style={{ "--fill": `${fill}%` } as CSSProperties} onChange={(event) => onChange(event.target.valueAsNumber)} />;
}
export function CharBar({ length, min, max, label }: { length: number; min: number; max: number; label: string }) {
  const good = length >= min && length <= max;
  return (
    <div className="grid gap-1" role="img" aria-label={`${label}: ${length} characters, ${min} to ${max} recommended`}>
      <div className="relative h-1 overflow-hidden rounded-full bg-raised"><div className={cx("h-full rounded-full transition-[width]", good ? "bg-ok" : "bg-warn")} style={{ width: `${Math.min(100, (length / max) * 100)}%` }} /></div>
      <div className="flex justify-between text-xs text-dim"><span>{good ? "Good length" : length < min ? "Too short" : "Too long"}</span><span className="num">{length} of {min} to {max}</span></div>
    </div>
  );
}

/* JSON */
export function JsonView({ value, className, testId }: { value: unknown; className?: string; testId?: string }) {
  const text = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "");
  const shown = text.length > 60_000 ? `${text.slice(0, 60_000)}\n…` : text;
  const parts = shown.split(/("(?:\\.|[^"\\])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g);
  return (
    <pre tabIndex={0} data-testid={testId} className={cx("well overflow-auto p-3.5 font-mono whitespace-pre-wrap [overflow-wrap:anywhere] text-xs leading-5 text-dim", className)}>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part;
        const color = part.startsWith('"') ? (/:$/.test(part) ? "text-accent" : "text-ok") : /^[tfn]/.test(part) ? "text-ink font-medium" : "text-warn";
        return <span key={i} className={color}>{part}</span>;
      })}
    </pre>
  );
}
/** JSON text area that only reports valid objects. */
export function JsonEditor({ value, onChange, label, rows = 12, testId }: { value: unknown; onChange: (value: unknown) => void; label: string; rows?: number; testId?: string }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [error, setError] = useState<string | null>(null);
  const own = useRef(JSON.stringify(value));
  useEffect(() => {
    const incoming = JSON.stringify(value);
    if (incoming === own.current) return;
    own.current = incoming;
    setText(JSON.stringify(value, null, 2));
    setError(null);
  }, [value]);
  return (
    <div className="grid gap-1.5">
      <textarea className="input num !text-xs !leading-5" rows={rows} spellCheck={false} aria-label={label} aria-invalid={error !== null} data-testid={testId} value={text}
        onChange={(event) => {
          setText(event.target.value);
          try {
            const parsed: unknown = JSON.parse(event.target.value);
            own.current = JSON.stringify(parsed);
            setError(null);
            onChange(parsed);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : "This is not valid JSON.");
          }
        }} />
      {error && <p role="alert" className="text-xs text-warn">{error}</p>}
    </div>
  );
}
