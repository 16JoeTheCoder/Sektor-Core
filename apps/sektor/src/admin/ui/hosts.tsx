import { CircleCheck, CircleX, Info, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { bindConfirm, bindToast, type ConfirmRequest, type Toast } from "../lib/dialog";
import { Button, IconButton, Modal } from "./kit";

const ICONS = { ok: CircleCheck, warn: TriangleAlert, bad: CircleX, info: Info } as const;
const COLORS = { ok: "text-ok", warn: "text-warn", bad: "text-bad", info: "text-sky" } as const;

export function Hosts() {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const tray = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bindConfirm((next) => setRequest((previous) => { previous?.resolve(false); return next; }));
    bindToast((next) => {
      setToasts((list) => [...list.slice(-2), next]);
      window.setTimeout(() => setToasts((list) => list.filter((item) => item.id !== next.id)), next.tone === "ok" ? 3600 : 7000);
    });
    return () => { bindConfirm(null); bindToast(null); };
  }, []);

  // Re-opening the popover keeps toasts above any dialog that opened later.
  useEffect(() => {
    const node = tray.current;
    if (!node) return;
    if (node.matches(":popover-open")) node.hidePopover();
    if (toasts.length > 0) node.showPopover();
  }, [toasts]);

  const answer = (ok: boolean) => { request?.resolve(ok); setRequest(null); };
  return (
    <>
      {request && (
        <Modal title={request.title} onClose={() => answer(false)} width="26rem" footer={
          <><Button onClick={() => answer(false)} autoFocus>Cancel</Button><Button variant={request.tone === "danger" ? "danger" : "primary"} onClick={() => answer(true)}>{request.confirmLabel}</Button></>
        }><p className="text-soft">{request.body}</p></Modal>
      )}
      <div
        ref={tray}
        popover="manual"
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed top-auto right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] left-4 z-50 m-0 w-auto gap-2 overflow-visible border-0 bg-transparent p-0 text-ink open:grid sm:right-5 lg:bottom-5 sm:left-auto sm:w-96"
      >
        {toasts.map((item) => {
          const Icon = ICONS[item.tone];
          return (
            <div key={item.id} className="anim-rise card pointer-events-auto flex items-start gap-3 border-edge! bg-card! py-2.5 pr-2 pl-3.5" style={{ boxShadow: "var(--adm-shadow-pop)" }}>
              <Icon size={18} className={`mt-1.5 shrink-0 ${COLORS[item.tone]}`} aria-hidden />
              <p className="min-w-0 flex-1 py-1 text-[0.8125rem] leading-5 break-words">{item.text}</p>
              <IconButton label="Dismiss" icon={X} onClick={() => setToasts((list) => list.filter((entry) => entry.id !== item.id))} />
            </div>
          );
        })}
      </div>
    </>
  );
}
