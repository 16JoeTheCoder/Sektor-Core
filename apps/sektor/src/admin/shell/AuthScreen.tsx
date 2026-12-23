import type { AuthUser } from "@sektor/core";
import { Eye, EyeOff, TriangleAlert } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { api, errorMessage, isCode } from "../lib/api";
import { Button, cx, IconButton } from "../ui/kit";

const GOOD_LENGTH = 10;

/** Schematic of a page and its variables. It shows what the product does before anyone signs in. */
function Schematic() {
  const rows = [
    { label: "Headline", x: 42, y: 66, w: 190, h: 18 }, { label: "Supporting text", x: 42, y: 98, w: 150, h: 10 },
    { label: "Main button", x: 42, y: 124, w: 62, h: 20 }, { label: "Product image", x: 262, y: 58, w: 156, h: 96 },
    { label: "Metrics", x: 42, y: 184, w: 376, h: 44 }, { label: "Features", x: 42, y: 250, w: 376, h: 76 },
  ];
  return (
    <svg viewBox="0 0 640 372" className="w-full" aria-hidden>
      <rect x="20" y="16" width="420" height="340" rx="10" fill="var(--adm-card)" stroke="var(--adm-border)" />
      <path d="M20 40h420" stroke="var(--adm-border)" /><circle cx="36" cy="28" r="3" fill="var(--adm-edge)" /><circle cx="47" cy="28" r="3" fill="var(--adm-edge)" /><circle cx="58" cy="28" r="3" fill="var(--adm-edge)" />
      {rows.map((row, i) => {
        const y = 66 + i * 48;
        const mid = row.y + row.h / 2;
        return (
          <g key={row.label}>
            <rect x={row.x} y={row.y} width={row.w} height={row.h} rx="4" fill={i === 2 ? "var(--adm-accent)" : "var(--adm-card-alt)"} stroke={i === 2 ? "var(--adm-accent)" : "var(--adm-border)"} />
            <path d={`M${row.x + row.w} ${mid}C${Math.max(row.x + row.w + 60, 440)} ${mid} 440 ${y + 13} 482 ${y + 13}`} fill="none" stroke="var(--adm-accent)" strokeOpacity=".6" />
            <circle cx={row.x + row.w} cy={mid} r="2.5" fill="var(--adm-accent)" />
            <rect x="482" y={y} width="140" height="26" rx="6" fill="var(--adm-card)" stroke="var(--adm-border)" />
            <text x="494" y={y + 17} fill="var(--adm-ink)" fontSize="11" fontFamily="var(--font-sans)">{row.label}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function AuthScreen({ mode, onDone, onAlreadySetUp }: { mode: "setup" | "signin"; onDone: (me: AuthUser) => void; onAlreadySetUp: () => void }) {
  const setup = mode === "setup";
  const ids = { name: useId(), email: useId(), password: useId(), error: useId() };
  const [busy, setBusy] = useState(false);
  const [visible, setVisible] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const read = (key: string) => String(form.get(key) ?? "");
    setBusy(true);
    setError(null);
    try {
      const credentials = { email: read("email").trim(), password: read("password") };
      onDone(setup ? await api("POST /api/auth/setup", { body: { ...credentials, name: read("name").trim() } }) : await api("POST /api/auth/login", { body: credentials }));
    } catch (cause) {
      if (isCode(cause, "SETUP_DONE")) return onAlreadySetUp();
      setError(isCode(cause, "UNAUTHORIZED") ? "That email and password don't match." : errorMessage(cause));
      setBusy(false);
    }
  };

  return (
    <main className="grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
      <div className="flex flex-col justify-center px-5 py-12 sm:px-12 lg:px-16">
        <div className="mx-auto w-full max-w-sm">
          <p className="font-display text-xl font-bold tracking-[-0.03em]">Sektor</p>
          <h1 className="mt-10 font-display text-3xl leading-9 font-semibold tracking-[-0.035em]">{setup ? "Create the owner account" : "Sign in"}</h1>
          <p className="mt-2 text-soft">{setup ? "This account controls the site, its users and its tokens." : "Use your account for this site."}</p>
          <form className="mt-8 grid gap-5" onSubmit={(event) => void submit(event)} data-testid={setup ? "setup-form" : "signin-form"}>
            {setup && (
              <div className="grid gap-1.5"><label className="label" htmlFor={ids.name}>Name</label>
                <input id={ids.name} className="input" name="name" autoComplete="name" required maxLength={80} autoFocus /></div>
            )}
            <div className="grid gap-1.5"><label className="label" htmlFor={ids.email}>Email</label>
              <input id={ids.email} className="input" name="email" type="email" autoComplete="username" required maxLength={254} autoFocus={!setup} /></div>
            <div className="grid gap-1.5"><label className="label" htmlFor={ids.password}>Password</label>
              <div className="relative">
                <input id={ids.password} className="input pr-11" name="password" type={visible ? "text" : "password"} autoComplete={setup ? "new-password" : "current-password"} required minLength={setup ? GOOD_LENGTH : 1} maxLength={200}
                  value={password} onChange={(event) => setPassword(event.target.value)} aria-describedby={error ? ids.error : undefined} />
                <IconButton label={visible ? "Hide password" : "Show password"} icon={visible ? EyeOff : Eye} onClick={() => setVisible(!visible)} className="absolute top-1/2 right-1 -translate-y-1/2" />
              </div>
              {setup && <p className={cx("num text-xs", password.length >= GOOD_LENGTH ? "text-ok" : "text-dim")}>{password.length >= GOOD_LENGTH ? "Long enough" : `${password.length} of ${GOOD_LENGTH} characters`}</p>}
            </div>
            {error && <p id={ids.error} role="alert" className="flex items-start gap-2 text-[0.8125rem] text-warn"><TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />{error}</p>}
            <Button type="submit" variant="primary" busy={busy} className="min-h-11 w-full text-sm!">{setup ? "Create account" : "Sign in"}</Button>
          </form>
        </div>
      </div>
      <div className="hidden items-center border-l border-line bg-side px-10 lg:flex xl:px-16"><Schematic /></div>
    </main>
  );
}
