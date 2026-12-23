import { lazy, Suspense, useMemo } from "react";
import { useAdmin } from "../lib/context";
import { navigate, useRoute } from "../lib/router";
import { PageHeader, Skeleton } from "../ui/kit";
import { TabBar } from "../ui/tabs";

const Appearance = lazy(() => import("./settings/Appearance"));
const VersionsPanel = lazy(() => import("../versions/VersionsPanel"));
const Modules = lazy(() => import("./settings/Modules"));
const Facts = lazy(() => import("./settings/Facts"));
const Theme = lazy(() => import("./settings/Theme"));
const Users = lazy(() => import("./settings/Users"));

const ALL_TABS = [
  { id: "appearance", label: "Appearance", view: Appearance, ownerOnly: false },
  { id: "versions", label: "Versions", view: VersionsPanel, ownerOnly: false },
  { id: "modules", label: "Modules", view: Modules, ownerOnly: false },
  { id: "facts", label: "Facts", view: Facts, ownerOnly: false },
  { id: "theme", label: "Site Theme", view: Theme, ownerOnly: false },
  { id: "users", label: "Users", view: Users, ownerOnly: true },
] as const;

export default function Settings() {
  const { isOwner } = useAdmin();
  const { segments } = useRoute();

  const visibleTabs = useMemo(
    () => ALL_TABS.filter((item) => !item.ownerOnly || isOwner),
    [isOwner],
  );

  // If a non-owner navigates directly to /admin/settings/users, still resolve Users so it shows the polite owner-only guard.
  const requested = segments[1];
  const tab =
    ALL_TABS.find((item) => item.id === requested && (!item.ownerOnly || isOwner || requested === "users")) ??
    visibleTabs[0] ??
    ALL_TABS[0];
  const View = tab.view;

  return (
    <>
      <PageHeader title="Settings" detail="Appearance, versions, R2 backups, facts, public site theme, and access control." />
      <TabBar
        label="Settings"
        tabs={visibleTabs}
        value={visibleTabs.some((t) => t.id === tab.id) ? tab.id : (visibleTabs[0]?.id ?? tab.id)}
        onChange={(id) => void navigate(`/admin/settings/${id}`)}
      />
      <div role="tabpanel" aria-labelledby={`tab-${tab.id}`}>
        <Suspense fallback={<Skeleton className="h-96" />}>
          <View />
        </Suspense>
      </div>
    </>
  );
}
