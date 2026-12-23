import type { CoreEngine } from "./contracts";
import { apcaContrast, checkTheme } from "./apca";
import { estimateTokens } from "./brief";
import { evaluatePage, evaluatePost } from "./policy";
import { diffSections, hydrateDefaults, resolveSections, validateFields } from "./schema";

export * from "./contracts";
export * from "./schema";
export * from "./patch";
export * from "./apca";
export * from "./policy";
export * from "./media";
export * from "./sentinel";
export * from "./brief";
export * from "./branch";
export * from "./sectors";
export * from "./versions";

/** Compile-time proof that the module exports match the frozen CoreEngine contract. */
export const core = {
  apcaContrast, checkTheme, validateFields, hydrateDefaults, resolveSections, diffSections, evaluatePage, evaluatePost, estimateTokens,
} satisfies CoreEngine;
