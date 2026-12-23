import { useEffect, useRef, type KeyboardEvent } from "react";
import { cx } from "./kit";

export function TabBar({ tabs, value, onChange, label }: { tabs: readonly { id: string; label: string }[]; value: string; onChange: (id: string) => void; label: string }) {
  const list = useRef<HTMLDivElement>(null);
  // On narrow screens the bar scrolls; keep the active tab in view.
  useEffect(() => {
    const bar = list.current;
    const tab = bar?.querySelector<HTMLElement>(`#tab-${value}`);
    if (bar && tab) bar.scrollLeft = tab.offsetLeft - bar.offsetLeft - (bar.clientWidth - tab.offsetWidth) / 2;
  }, [value]);
  const onKey = (event: KeyboardEvent) => {
    const delta = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!delta) return;
    event.preventDefault();
    const next = tabs[(tabs.findIndex((tab) => tab.id === value) + delta + tabs.length) % tabs.length];
    if (!next) return;
    onChange(next.id);
    list.current?.querySelector<HTMLElement>(`#tab-${next.id}`)?.focus();
  };
  return (
    <div ref={list} role="tablist" aria-label={label} onKeyDown={onKey} className="mb-6 flex flex-wrap gap-x-1 gap-y-1 border-b border-line">
      {tabs.map((tab) => (
        <button key={tab.id} id={`tab-${tab.id}`} data-testid={`tab-${tab.id}`} type="button" role="tab" aria-selected={tab.id === value} tabIndex={tab.id === value ? 0 : -1} onClick={() => onChange(tab.id)}
          className={cx("-mb-px min-h-10 shrink-0 border-b-2 px-3.5 text-[0.8125rem] font-medium transition-colors focus-visible:outline-offset-[-2px]", tab.id === value ? "border-blue text-ink" : "border-transparent text-soft hover:text-ink")}>{tab.label}</button>
      ))}
    </div>
  );
}
