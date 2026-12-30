import { createContext, useContext } from "react";

export interface User {
  id: string;
  email: string;
}

export interface AuthContextValue {
  user: User | null;
  loading: boolean;
  /** Leaves the page for GitHub, which returns to it. */
  signInWithGitHub: () => Promise<void>;
  /** The `botCheck` of these three: a token from hooks/useBotCheck. */
  signInWithPassword: (email: string, password: string, botCheck?: string) => Promise<void>;
  /** Creates the account and mails a code to confirm it with setPassword. */
  signUp: (email: string, password: string, botCheck?: string) => Promise<void>;
  /** Mails a code, if the address has an account. */
  requestCode: (email: string, botCheck?: string) => Promise<void>;
  /** With the mailed code: confirms the address and sets the password. */
  setPassword: (email: string, code: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** Coming back from GitHub didn't work. */
  gitHubFailed: boolean;
  clearGitHubFailed: () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within an AuthProvider");
  return ctx;
}
