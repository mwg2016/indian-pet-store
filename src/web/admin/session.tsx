import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { type AdminSession, adminApi } from "../lib/api";

interface SessionState {
  session: AdminSession | null;
  login: { cloudflare_access: boolean; password: boolean } | null;
  loading: boolean;
  refresh: () => Promise<void>;
  can: (perm: string) => boolean;
}

const Ctx = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AdminSession | null>(null);
  const [login, setLogin] = useState<SessionState["login"]>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const r = await adminApi.session();
      if (r.user) {
        setSession(r as AdminSession);
        setLogin(null);
      } else {
        setSession(null);
        setLogin((r as any).login ?? { cloudflare_access: false, password: true });
      }
    } catch {
      setSession(null);
      setLogin({ cloudflare_access: false, password: true });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onUnauth = () => void refresh();
    window.addEventListener("admin:unauthorized", onUnauth);
    return () => window.removeEventListener("admin:unauthorized", onUnauth);
  }, [refresh]);

  const can = useCallback((perm: string) => !!session?.permissions.includes(perm), [session]);
  return <Ctx.Provider value={{ session, login, loading, refresh, can }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

/** Renders children only when the signed-in user has the permission (UI hint only — the server enforces). */
export function Can({ perm, children, fallback = null }: { perm: string; children: ReactNode; fallback?: ReactNode }) {
  const { can } = useSession();
  return <>{can(perm) ? children : fallback}</>;
}
