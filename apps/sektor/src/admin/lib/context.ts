import type { AuthUser, InstalledSectorState, ModuleManifest, OperatorLaunchContext, SectorCatalogItem, SiteI18nConfig } from "@sektor/core";
import { createContext, useContext } from "react";

export interface SiteBrand {
  name: string;
  logoUrl: string | null;
}

export interface AdminContextValue {
  me: AuthUser;
  modules: ModuleManifest[];
  reloadModules: () => Promise<void>;
  setModules: (modules: ModuleManifest[]) => void;
  sectors: SectorCatalogItem[];
  installedSectors: InstalledSectorState[];
  registrySource: "remote" | "bundled";
  appVersion: string;
  reloadSectors: () => Promise<void>;
  siteBrand: SiteBrand;
  canEdit: boolean;
  isOwner: boolean;
  /** Refreshes the status badge after something that can change it. */
  reloadStatus: () => void;
  openPalette: () => void;
  /** Screens that need the full width fold the sidebar while they are open. */
  setFocusMode: (on: boolean) => void;
  /** Opens the Operator drawer (Cmd/Ctrl+J), optionally aimed at one page, section, record, SKU, image or file. */
  openOperator: (launch?: OperatorLaunchContext) => void;
  /** Site languages; one locale means the locale pill stays hidden. */
  i18n: SiteI18nConfig;
  reloadI18n: () => void;
}

export const AdminContext = createContext<AdminContextValue | null>(null);

export function useAdmin(): AdminContextValue {
  const value = useContext(AdminContext);
  if (!value) throw new Error("useAdmin must be used inside the admin shell");
  return value;
}
