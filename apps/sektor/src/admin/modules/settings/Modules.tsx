import type { ModuleManifest } from "@sektor/core";
import { Braces, ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { confirmDialog, toast } from "../../lib/dialog";
import { plural } from "../../lib/format";
import { navigate, useRoute } from "../../lib/router";
import { NamedIcon } from "../../ui/icons";
import { Badge, Button, cx, IconButton, JsonEditor } from "../../ui/kit";
import { ModuleBuilder } from "./ModuleBuilder";

const LOCKED = ["dashboard", "settings"];
/** Same order as the sidebar, so moving an item here moves it there. */
const GROUPS: { id: ModuleManifest["group"]; label: string }[] = [{ id: "workspace", label: "Workspace" }, { id: "content", label: "Content" }, { id: "custom", label: "Your modules" }, { id: "system", label: "System" }];

function ConfigEditor({ module, onSaved }: { module: ModuleManifest; onSaved: (module: ModuleManifest) => void }) {
  const [value, setValue] = useState<Record<string, unknown> | null>(module.config);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!value) return;
    setBusy(true);
    try { onSaved(await api("PUT /api/modules/:slug", { params: { slug: module.slug }, body: { config: value } })); toast(`${module.label} configuration saved.`); } catch (error) { toast(errorMessage(error), "warn"); } finally { setBusy(false); }
  };
  return (
    <div className="grid gap-3 border-t border-line p-4">
      <JsonEditor label={`${module.label} configuration`} rows={8} value={module.config} onChange={(next) => setValue(typeof next === "object" && next !== null && !Array.isArray(next) ? (next as Record<string, unknown>) : null)} />
      {value === null && <p role="alert" className="text-xs text-warn">The configuration must be a JSON object.</p>}
      <Button variant="primary" className="justify-self-end" busy={busy} disabled={!value} onClick={() => void save()}>Save configuration</Button>
    </div>
  );
}

export default function Modules() {
  const { modules: unsorted, setModules, reloadModules, isOwner } = useAdmin();
  const modules = GROUPS.flatMap((group) => unsorted.filter((module) => module.group === group.id));
  const route = useRoute();
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<ModuleManifest | null>(null);
  const [busy, setBusy] = useState(false);
  const building = route.query.get("new") === "1";
  const replace = (next: ModuleManifest) => setModules(modules.map((item) => (item.slug === next.slug ? next : item)));

  const toggle = async (module: ModuleManifest, enabled: boolean) => {
    replace({ ...module, enabled });
    try { replace(await api("PUT /api/modules/:slug", { params: { slug: module.slug }, body: { enabled } })); } catch (error) { replace(module); toast(errorMessage(error), "warn"); }
  };
  const move = async (index: number, delta: -1 | 1) => {
    const next = [...modules];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(index + delta, 0, item);
    setModules(next);
    setBusy(true);
    try { setModules(await api("POST /api/modules/reorder", { body: { slugs: next.map((module) => module.slug) } })); } catch (error) { setModules(modules); toast(errorMessage(error), "warn"); } finally { setBusy(false); }
  };
  const remove = async (module: ModuleManifest) => {
    if (!(await confirmDialog({ title: `Delete ${module.label}?`, body: `The module and its ${plural(module.recordCount, "entry", "entries")} are removed for good.`, confirmLabel: "Delete module", tone: "danger" }))) return;
    try { await api("DELETE /api/modules/:slug", { params: { slug: module.slug } }); toast(`${module.label} deleted.`); await reloadModules(); } catch (error) { toast(errorMessage(error), "warn"); }
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-soft">{plural(modules.filter((module) => module.enabled).length, "module")} in the sidebar</p>
        <Button testId="register-module" variant="primary" icon={Plus} disabled={!isOwner} onClick={() => void navigate("/admin/settings/modules?new=1")}>Register custom module</Button>
      </div>
      <ul className="grid gap-2">
        {modules.map((module, index) => (
          <li key={module.slug}>
            {modules[index - 1]?.group !== module.group && <h2 className="mt-3 mb-1.5 text-xs font-medium text-dim">{GROUPS.find((group) => group.id === module.group)?.label}</h2>}
            <div className="card">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 sm:pl-4">
              <span className={cx("grid size-9 shrink-0 place-items-center rounded-lg bg-raised", module.enabled ? "text-sky" : "text-dim")}><NamedIcon name={module.icon} /></span>
              <div className="min-w-0 flex-1 basis-24"><p className="flex flex-wrap items-center gap-2 font-medium">{module.label}{!module.builtIn && <Badge tone="info">Custom</Badge>}</p><p className="num truncate text-xs text-dim">{module.builtIn ? module.slug : `${module.slug}, ${plural(module.fields.length, "field")}, ${plural(module.recordCount, "entry", "entries")}`}</p></div>
              <div className="ml-auto flex items-center">
                {!module.builtIn && <><IconButton label={`Edit ${module.label}`} icon={Pencil} disabled={!isOwner} onClick={() => setEditing(module)} /><IconButton label={`Delete ${module.label}`} icon={Trash2} disabled={!isOwner} onClick={() => void remove(module)} /></>}
                <IconButton label={`Configure ${module.label}`} icon={Braces} aria-expanded={open === module.slug} disabled={!isOwner} onClick={() => setOpen(open === module.slug ? null : module.slug)} />
                <IconButton label={`Move ${module.label} up`} icon={ChevronUp} disabled={!isOwner || busy || modules[index - 1]?.group !== module.group} onClick={() => void move(index, -1)} />
                <IconButton label={`Move ${module.label} down`} icon={ChevronDown} disabled={!isOwner || busy || modules[index + 1]?.group !== module.group} onClick={() => void move(index, 1)} />
                <input type="checkbox" role="switch" className="switch ml-2" aria-label={`Show ${module.label}`} checked={module.enabled} disabled={!isOwner || LOCKED.includes(module.slug)} title={LOCKED.includes(module.slug) ? "This module is always on" : undefined} onChange={(event) => void toggle(module, event.target.checked)} />
              </div>
            </div>
            {open === module.slug && <ConfigEditor key={module.slug} module={module} onSaved={replace} />}
            </div>
          </li>
        ))}
      </ul>
      {(building || editing) && <ModuleBuilder module={editing} taken={modules.map((module) => module.slug)} onClose={() => { setEditing(null); if (building) void navigate("/admin/settings/modules", { replace: true }); }}
        onSaved={async (module, created) => { await reloadModules(); setEditing(null); toast(created ? `${module.label} is in the sidebar.` : `${module.label} saved.`); if (created) void navigate(`/admin/m/${module.slug}`); }} />}
    </>
  );
}
