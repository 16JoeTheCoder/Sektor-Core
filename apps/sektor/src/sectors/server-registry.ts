import type { CodeSectorServerDef } from "@sektor/core";
import { leadFormsCodeSector } from "./lead-forms/server";

/**
 * Active Tier 2 Code Sector server handlers.
 * Strictly server-only (ZERO React or admin UI imports).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const CODE_SECTORS_SERVER: CodeSectorServerDef<any, any>[] = [
  leadFormsCodeSector,
];
