import { useEffect, useState, type ReactNode } from "react";
import { authEnabled, devUserEmail } from "@/lib/authMode";
import * as api from "@/lib/authApi";
import { AuthContext, type AuthContextValue, type User } from "@/hooks/useAuth";
import { track } from "@/lib/analytics";

const devUser: User | null = devUserEmail ? { id: "dev-user", email: devUserEmail } : null;

// Marks a GitHub sign-in in flight across its redirect, so the return can be
// counted as a login.
const GITHUB_PENDING_KEY = "presio-github-login";
function takeGitHubPending(): boolean {
  try {
    const pending = sessionStorage.getItem(GITHUB_PENDING_KEY) !== null;
    sessionStorage.removeItem(GITHUB_PENDING_KEY);
    return pending;
  } catch {
    return false;
  }
}

/** On the address GitHub's failures return to. */
const FAILED_PARAM = "signin";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(devUser);
  // Nothing to load without accounts: don't sit in a loading state.
  const [loading, setLoading] = useState(authEnabled && !devUser);
  const [gitHubFailed, setGitHubFailed] = useState(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get(FAILED_PARAM) !== "failed") return false;
    // Off the address, so a reload doesn't say it again.
    url.searchParams.delete(FAILED_PARAM);
    url.searchParams.delete("error");
    url.searchParams.delete("error_description");
    window.history.replaceState(null, "", url.pathname + url.search);
    return true;
  });

  useEffect(() => {
    if (devUser || !authEnabled) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const next = await api.fetchUser();
        if (cancelled) return;
        // The same person stays the same object, so nothing reloads for it.
        setUser((prev) => (prev?.id === next?.id && prev?.email === next?.email ? prev : next));
        if (next && takeGitHubPending()) track("login", { method: "github" });
      } catch {
        // Offline, or the server is away: whoever we knew of stays signed in.
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void refresh();
    // Signed in or out in another tab meanwhile, or signed out by a new password.
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const value: AuthContextValue = {
    user,
    loading,
    signInWithGitHub: async () => {
      const { pathname, search } = window.location;
      const url = await api.gitHubUrl(pathname + search, `${pathname}?${FAILED_PARAM}=failed`);
      try {
        sessionStorage.setItem(GITHUB_PENDING_KEY, "1");
      } catch {
        // Storage blocked: the login just goes uncounted.
      }
      window.location.assign(url);
    },
    signInWithPassword: async (email, password, botCheck) => {
      // A GitHub sign-in started earlier and abandoned leaves its flag behind.
      takeGitHubPending();
      const { id, email: address } = await api.signIn(email, password, botCheck);
      setUser({ id, email: address });
      track("login", { method: "password" });
    },
    signUp: async (email, password, botCheck) => {
      await api.signUp(email, password, botCheck);
      track("signup");
    },
    requestCode: async (email, botCheck) => {
      await api.requestCode(email, botCheck);
    },
    setPassword: async (email, code, password) => {
      await api.setPassword(email, code, password);
    },
    signOut: async () => {
      await api.signOut();
      setUser(null);
    },
    gitHubFailed,
    clearGitHubFailed: () => setGitHubFailed(false),
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
