import type { ComponentType } from "react";
import { CUSTOM_CODE_SECTORS_ADMIN } from "./custom/admin";
import { LeadFormsAdminPanel } from "./lead-forms/AdminPanel";
import { RedirectsAdminPanel } from "./redirects-manager/AdminPanel";
import { StockManagerAdminPanel } from "./stock-manager/AdminPanel";
import { WebhooksAdminPanel } from "./webhooks-automation/AdminPanel";
import { NextPassAdminPanel } from "./next-pass/AdminPanel";

export interface CodeSectorAdminPanelProps {
  slug: string;
  readOnly?: boolean;
  onToast?: (msg: string, tone?: "ok" | "err") => void;
}

/**
 * Active Tier 2 Code Sector admin panels.
 * Imported only inside the React admin SPA (never in public Astro pages).
 */
export const CODE_SECTORS_ADMIN: Record<string, ComponentType<CodeSectorAdminPanelProps>> = {
  "lead-forms": LeadFormsAdminPanel,
  "stock-manager": StockManagerAdminPanel,
  "redirects-manager": RedirectsAdminPanel,
  "webhooks-automation": WebhooksAdminPanel,
  "next-pass": NextPassAdminPanel,
  ...CUSTOM_CODE_SECTORS_ADMIN,
};
