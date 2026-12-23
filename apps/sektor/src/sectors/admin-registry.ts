import type { ComponentType } from "react";
import { LeadFormsAdminPanel } from "./lead-forms/AdminPanel";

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
};
