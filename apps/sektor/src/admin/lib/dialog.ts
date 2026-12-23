/** Promise-based confirm and toast channels. The hosts that draw them live in ui/hosts.tsx. */
export interface ConfirmRequest { title: string; body: string; confirmLabel: string; tone?: "danger" | "primary"; resolve: (ok: boolean) => void }
export type ToastTone = "ok" | "warn" | "bad" | "info";
export interface Toast { id: number; tone: ToastTone; text: string }

let showConfirm: ((request: ConfirmRequest) => void) | null = null;
let showToast: ((toast: Toast) => void) | null = null;
let nextId = 1;

export const bindConfirm = (handler: typeof showConfirm) => { showConfirm = handler; };
export const bindToast = (handler: typeof showToast) => { showToast = handler; };

export function confirmDialog(request: Omit<ConfirmRequest, "resolve">): Promise<boolean> {
  return new Promise((resolve) => {
    if (showConfirm) showConfirm({ ...request, resolve });
    else resolve(false);
  });
}
export function toast(text: string, tone: ToastTone = "ok"): void {
  showToast?.({ id: nextId++, tone, text });
}
