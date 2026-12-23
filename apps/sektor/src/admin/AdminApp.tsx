import type { AuthUser } from "@sektor/core";
import { useCallback, useEffect, useState } from "react";
import { api, ApiFailure, errorMessage, SIGNED_OUT_EVENT } from "./lib/api";
import { toast } from "./lib/dialog";
import { clearCache } from "./lib/use-api";
import { AuthScreen } from "./shell/AuthScreen";
import { Shell } from "./shell/Shell";
import { AdminThemeProvider } from "./themes/ThemeProvider";
import { Hosts } from "./ui/hosts";
import { ErrorState } from "./ui/kit";

type Session =
  | { state: "loading" }
  | { state: "setup" }
  | { state: "signin" }
  | { state: "ready"; me: AuthUser }
  | { state: "error"; message: string };

export default function AdminApp() {
  const [session, setSession] = useState<Session>({ state: "loading" });

  const load = useCallback(async () => {
    setSession({ state: "loading" });
    try {
      const status = await api("GET /api/auth/status");
      if (status.needsSetup) return setSession({ state: "setup" });
      if (!status.authenticated) return setSession({ state: "signin" });
      setSession({ state: "ready", me: await api("GET /api/auth/me") });
    } catch (error) {
      if (error instanceof ApiFailure && error.code === "UNAUTHORIZED") setSession({ state: "signin" });
      else setSession({ state: "error", message: errorMessage(error) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onSignedOut = () => {
      clearCache();
      setSession((previous) => {
        if (previous.state === "ready") toast("Your session ended. Sign in again to continue.", "warn");
        return { state: "signin" };
      });
    };
    window.addEventListener(SIGNED_OUT_EVENT, onSignedOut);
    return () => window.removeEventListener(SIGNED_OUT_EVENT, onSignedOut);
  }, []);

  const authenticated = session.state === "ready";
  const persistRemote = session.state === "ready" && session.me.role !== "viewer";

  return (
    <AdminThemeProvider authenticated={authenticated} persistRemote={persistRemote}>
      {session.state === "loading" && (
        <div className="boot" role="status">
          <span className="boot-bar" />
          <span className="sr-only">Loading the admin</span>
        </div>
      )}
      {session.state === "error" && (
        <main className="mx-auto grid min-h-dvh max-w-xl place-content-center p-4">
          <ErrorState message={session.message} onRetry={() => void load()} />
        </main>
      )}
      {(session.state === "setup" || session.state === "signin") && (
        <AuthScreen
          key={session.state}
          mode={session.state}
          onDone={(me) => setSession({ state: "ready", me })}
          onAlreadySetUp={() => setSession({ state: "signin" })}
        />
      )}
      {session.state === "ready" && (
        <Shell
          me={session.me}
          onSignOut={() => {
            clearCache();
            setSession({ state: "signin" });
          }}
        />
      )}
      <Hosts />
    </AdminThemeProvider>
  );
}
