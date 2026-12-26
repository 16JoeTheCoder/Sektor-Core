import { LOCALE_PRESETS, type SiteI18nConfig } from "@sektor/core";
import { Languages as LanguagesIcon, Plus, Star, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { toast } from "../../lib/dialog";
import { AgentButton } from "../../ui/AgentButton";
import { Badge, Button, Panel } from "../../ui/kit";

/** Site languages. Two or more turn on the locale pill in every editor and `?lang=` on the public site. */
export default function Languages() {
  const { canEdit, i18n, reloadI18n } = useAdmin();
  const [draft, setDraft] = useState<SiteI18nConfig>(i18n);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(i18n), [i18n]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(i18n);
  const preset = LOCALE_PRESETS.find((p) => p.code === code);
  const add = () => {
    if (!preset || draft.locales.some((l) => l.code === preset.code)) return;
    setDraft((d) => ({ ...d, enabled: true, locales: [...d.locales, preset] }));
    setCode("");
  };
  const save = async () => {
    setBusy(true);
    try {
      await api("PUT /api/settings/i18n", { body: { ...draft, enabled: draft.locales.length > 1 } });
      reloadI18n();
      toast("Languages saved.", "ok");
    } catch (e) { toast(errorMessage(e), "warn"); } finally { setBusy(false); }
  };
  return (
    <Panel title="Languages" note={<Badge tone="plain" icon={LanguagesIcon}>{draft.locales.length} {draft.locales.length === 1 ? "language" : "languages"}</Badge>}
      action={i18n.locales.some((l) => l.code === "id") ? <AgentButton source="settings" label="Indonesian translations" targetRef="@page:home" focus={{ kind: "settings", slug: "languages" }} prompt="/translate-id">Translate with Agent</AgentButton> : undefined}>
      <ul className="grid gap-2" data-testid="locale-list">
        {draft.locales.map((l) => (
          <li key={l.code} className="well flex items-center gap-3 px-3 py-2.5">
            <span className="num w-10 text-xs font-semibold uppercase">{l.code}</span>
            <span className="min-w-0 flex-1 truncate text-sm">{l.nativeLabel} <span className="text-dim">({l.label})</span></span>
            {draft.defaultLocale === l.code ? <Badge tone="info" icon={Star}>Default</Badge> : canEdit && <Button size="sm" variant="ghost" onClick={() => setDraft((d) => ({ ...d, defaultLocale: l.code }))}>Make default</Button>}
            {canEdit && draft.defaultLocale !== l.code && <button type="button" className="icon-btn" aria-label={`Remove ${l.label}`} onClick={() => setDraft((d) => ({ ...d, locales: d.locales.filter((x) => x.code !== l.code) }))}><Trash2 size={15} aria-hidden /></button>}
          </li>
        ))}
      </ul>
      {canEdit && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <select className="input w-56" aria-label="Add a language" value={code} onChange={(e) => setCode(e.target.value)} data-testid="add-locale">
            <option value="">Add a language…</option>
            {LOCALE_PRESETS.filter((p) => !draft.locales.some((l) => l.code === p.code)).map((p) => <option key={p.code} value={p.code}>{p.nativeLabel} ({p.code})</option>)}
          </select>
          <Button icon={Plus} disabled={!preset} onClick={add}>Add</Button>
          <span className="flex-1" />
          <Button variant="primary" busy={busy} disabled={!dirty} onClick={() => void save()} testId="save-locales">Save languages</Button>
        </div>
      )}
    </Panel>
  );
}
