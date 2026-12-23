import type { AuthUser, InstalledSectorState, ModuleManifest, SectorCatalogItem } from "@sektor/core";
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
}

export const AdminContext = createContext<AdminContextValue | null>(null);

export function useAdmin(): AdminContextValue {
  const value = useContext(AdminContext);
  if (!value) throw new Error("useAdmin must be used inside the admin shell");
  return value;
}
