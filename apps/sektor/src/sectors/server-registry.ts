import type { CodeSectorServerDef } from "@sektor/core";
import { CUSTOM_CODE_SECTORS_SERVER } from "./custom/server";
import { leadFormsCodeSector } from "./lead-forms/server";
import { redirectsManagerCodeSector } from "./redirects-manager/server";
import { stockManagerCodeSector } from "./stock-manager/server";
import { webhooksAutomationCodeSector } from "./webhooks-automation/server";
import { nextPassCodeSector } from "./next-pass/server";

/**
 * Active Tier 2 Code Sector server handlers: the five official Sectors plus site-owned ones from ./custom.
 * Strictly server-only (ZERO React or admin UI imports). Each answers 404 while uninstalled.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const CODE_SECTORS_SERVER: CodeSectorServerDef<any, any>[] = [
  stockManagerCodeSector,
  leadFormsCodeSector,
  redirectsManagerCodeSector,
  webhooksAutomationCodeSector,
  nextPassCodeSector,
  ...CUSTOM_CODE_SECTORS_SERVER,
];
