import { USER_CAPS, type AuthUser, type Role, type UserCap } from "@sektor/core";
import { KeyRound, Trash2, UserPlus } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { api, errorMessage } from "../../lib/api";
import { useAdmin } from "../../lib/context";
import { confirmDialog, toast } from "../../lib/dialog";
import { plural, timeAgo } from "../../lib/format";
import { useApi } from "../../lib/use-api";
import { Badge, Button, Empty, ErrorState, Field, IconButton, Modal, Skeleton } from "../../ui/kit";

const CAP_LABEL: Record<UserCap, string> = { "backlog.review": "Reviews Next Pass", "code.maintain": "Maintains code", "memory.curate": "Curates memory" };

const ROLES: { value: Role; label: string; detail: string }[] = [
  { value: "owner", label: "Owner", detail: "Full control, including users and tokens" }, { value: "editor", label: "Editor", detail: "Edits content, media and agents" }, { value: "viewer", label: "Viewer", detail: "Can look, can't change anything" },
];

function AddUser({ onClose, onAdded }: { onClose: () => void; onAdded: (user: AuthUser) => void }) {
  const ids = { name: useId(), email: useId(), password: useId() };
  const [role, setRole] = useState<Role>("editor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try { onAdded(await api("POST /api/settings/users", { body: { name: String(form.get("name")).trim(), email: String(form.get("email")).trim(), password: String(form.get("password")), role } })); } catch (cause) { setError(errorMessage(cause)); setBusy(false); }
  };
  return (
    <Modal title="Add a user" onClose={onClose} width="30rem" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="add-user" busy={busy}>Add user</Button></>}>
      <form id="add-user" className="grid gap-5" onSubmit={(event) => void submit(event)}>
        <Field label="Name" id={ids.name}><input id={ids.name} name="name" className="input" autoFocus required maxLength={80} autoComplete="off" /></Field>
        <Field label="Email" id={ids.email}><input id={ids.email} name="email" type="email" className="input" required maxLength={254} autoComplete="off" /></Field>
        <Field label="Password" id={ids.password} hint="At least 10 characters. Share it with them directly."><input id={ids.password} name="password" type="password" className="input" required minLength={10} maxLength={200} autoComplete="new-password" /></Field>
        <fieldset className="grid gap-2"><legend className="label mb-1.5">Role</legend>{ROLES.map((item) => <label key={item.value} className="well flex items-center gap-3 px-3 py-2.5 has-checked:border-accent has-checked:bg-raised"><input type="radio" name="role" value={item.value} checked={role === item.value} onChange={() => setRole(item.value)} className="accent-accent" /><span><span className="block text-[0.8125rem] font-medium">{item.label}</span><span className="text-xs text-soft">{item.detail}</span></span></label>)}</fieldset>
        {error && <p role="alert" className="text-[0.8125rem] text-warn">{error}</p>}
      </form>
    </Modal>
  );
}
function ResetPassword({ user, onClose }: { user: AuthUser; onClose: () => void }) {
  const id = useId();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try { await api("POST /api/settings/users/:id/password", { params: { id: user.id }, body: { password } }); toast(`Password changed. ${user.name} is signed out everywhere.`); onClose(); } catch (cause) { setError(errorMessage(cause)); setBusy(false); }
  };
  return (
    <Modal title={`Reset password for ${user.name}`} description="This signs them out on every device." onClose={onClose} width="28rem" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="reset-password" busy={busy} disabled={password.length < 10}>Reset password</Button></>}>
      <form id="reset-password" onSubmit={(event) => void submit(event)}><Field label="New password" id={id} error={error} hint="At least 10 characters."><input id={id} type="password" className="input" autoFocus required minLength={10} maxLength={200} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} /></Field></form>
    </Modal>
  );
}

export default function Users() {
  const { isOwner, me } = useAdmin();
  const users = useApi(isOwner ? "GET /api/settings/users" : null);
  const [adding, setAdding] = useState(false);
  const [resetting, setResetting] = useState<AuthUser | null>(null);
  if (!isOwner) return <Empty icon={KeyRound} title="Only owners can manage users" body="Ask an owner to change your role or reset your password." />;
  if (!users.data) return users.error ? <ErrorState message={users.error.message} onRetry={() => void users.reload()} /> : <Skeleton className="h-64" />;
  const owners = users.data.filter((user) => user.role === "owner").length;
  const remove = async (user: AuthUser) => {
    if (!(await confirmDialog({ title: `Remove ${user.name}?`, body: "They lose access straight away. Their past edits stay.", confirmLabel: "Remove user", tone: "danger" }))) return;
    try { await api("DELETE /api/settings/users/:id", { params: { id: user.id } }); users.set((list) => list?.filter((item) => item.id !== user.id)); toast(`${user.name} removed.`); } catch (error) { toast(errorMessage(error), "warn"); }
  };
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3"><p className="text-soft">{plural(users.data.length, "user")}</p><Button variant="primary" icon={UserPlus} onClick={() => setAdding(true)}>Add user</Button></div>
      <ul className="card divide-y divide-line">
        {users.data.map((user) => (
          <li key={user.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-raised font-semibold text-ink" aria-hidden>{user.name.slice(0, 1).toUpperCase()}</span>
            <div className="min-w-0 flex-1 basis-40"><p className="truncate font-medium">{user.name}{user.id === me.id && <span className="ml-2 text-xs font-normal text-dim">You</span>}</p><p className="truncate text-xs text-soft">{user.email}</p></div>
            <span className="flex justify-end sm:w-20 sm:justify-start"><Badge tone={user.role === "owner" ? "info" : "plain"}>{ROLES.find((role) => role.value === user.role)?.label}</Badge></span>
            {user.role !== "owner" && (
              <span className="flex flex-wrap gap-1 max-sm:pl-13" data-testid="user-caps">
                {USER_CAPS.map((cap) => {
                  const on = user.caps?.includes(cap) ?? false;
                  return <button key={cap} type="button" className="chip tap text-2xs" aria-pressed={on} onClick={() => void (async () => {
                    const next = on ? (user.caps ?? []).filter((c) => c !== cap) : [...(user.caps ?? []), cap];
                    try { await api("PUT /api/settings/users/:id/caps", { params: { id: user.id }, body: { caps: next } }); users.set((list) => list?.map((u) => (u.id === user.id ? { ...u, caps: next } : u))); } catch (error) { toast(errorMessage(error), "warn"); }
                  })()}>{CAP_LABEL[cap]}</button>;
                })}
              </span>
            )}
            <p className="flex-1 text-xs max-sm:pl-13 sm:w-40 sm:flex-none text-soft">{user.lastLoginAt ? `Signed in ${timeAgo(user.lastLoginAt).toLowerCase()}` : "Never signed in"}</p>
            <div className="-mr-2 ml-auto flex"><IconButton label={`Reset password for ${user.name}`} icon={KeyRound} onClick={() => setResetting(user)} /><IconButton label={`Remove ${user.name}`} icon={Trash2} disabled={user.id === me.id || (user.role === "owner" && owners === 1)} onClick={() => void remove(user)} /></div>
          </li>
        ))}
      </ul>
      {adding && <AddUser onClose={() => setAdding(false)} onAdded={(user) => { users.set((list) => [...(list ?? []), user]); setAdding(false); toast(`${user.name} can sign in now.`); }} />}
      {resetting && <ResetPassword user={resetting} onClose={() => setResetting(null)} />}
    </>
  );
}
