// The accounts API at /api/auth (server/accounts/). The login is an HttpOnly
// cookie: requests to our own origin carry it by themselves.

import type { User } from "@/hooks/useAuth";

const MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "Wrong email or password",
  EMAIL_NOT_VERIFIED: "Confirm your email address first",
  INVALID_EMAIL: "That doesn't look like an email address",
  PASSWORD_TOO_SHORT: "Use at least 8 characters for the password",
  PASSWORD_TOO_LONG: "That password is too long",
  INVALID_OTP: "That code isn't right",
  OTP_EXPIRED: "That code has expired. Ask for a new one.",
  TOO_MANY_ATTEMPTS: "Too many wrong codes. Ask for a new one.",
  MISSING_RESPONSE: "The check against bots didn't load. Reload the page and try again.",
  VERIFICATION_FAILED: "The check against bots failed. Try again.",
};

export class AuthError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

async function post<T>(path: string, body: object, botCheck?: string): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (botCheck) headers["x-captcha-response"] = botCheck;
  const res = await fetch(`/api/auth${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data as T;
  if (res.status === 429) throw new AuthError("RATE_LIMITED", "Too many tries. Wait a minute, then try again.");
  const code = typeof data.code === "string" ? data.code : "";
  throw new AuthError(code, MESSAGES[code] ?? data.message ?? "Something went wrong. Try again.");
}

/** Who is signed in. Throws when the server can't be asked. */
export async function fetchUser(): Promise<User | null> {
  const res = await fetch("/api/auth/get-session", { cache: "no-store" });
  if (!res.ok) throw new Error(`Couldn't check the login (${res.status})`);
  const data = (await res.json()) as { user: User } | null;
  return data && { id: data.user.id, email: data.user.email };
}

export const signIn = async (email: string, password: string, botCheck?: string): Promise<User> =>
  (await post<{ user: User }>("/sign-in/email", { email, password }, botCheck)).user;

export const signUp = (email: string, password: string, botCheck?: string) =>
  post("/sign-up/email", { email, password, name: "" }, botCheck);

export const requestCode = (email: string, botCheck?: string) => post("/email-otp/request-password-reset", { email }, botCheck);

export const setPassword = (email: string, otp: string, password: string) =>
  post("/email-otp/reset-password", { email, otp, password });

export const signOut = () => post("/sign-out", {});

/** Where to send the browser to sign in with GitHub. */
export const gitHubUrl = async (callbackURL: string, errorCallbackURL: string): Promise<string> =>
  (await post<{ url: string }>("/sign-in/social", { provider: "github", callbackURL, errorCallbackURL })).url;
