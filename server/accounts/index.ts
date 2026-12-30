// Accounts: email and password, and GitHub, through Better Auth on whichever
// SQLite the server uses. Node (node.ts) and Workers (worker/src/accounts.ts)
// each bring their database, secrets and way to send mail.
//
// An address counts as confirmed only once its owner proved it, and whoever
// proves it decides how to get in. So confirming a new account and resetting a
// password are one step: a code from the mail, together with the password to set.
// Someone who signed up with another person's address loses it there.

import bcrypt from "bcryptjs";
import { createKyselyAdapter, kyselyAdapter } from "@better-auth/kysely-adapter";
import type { BetterAuthOptions } from "better-auth";
// Without what it would import on demand: esbuild, which bundles worker/, gets the
// order of modules wrong when it does.
import { betterAuth } from "better-auth/minimal";
import { createAuthMiddleware } from "better-auth/api";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { bearer, captcha, emailOTP } from "better-auth/plugins";
import type { Accounts } from "../auth.js";
import { appOrigins, baseUrl } from "../lib/baseUrl.js";
import type { SqlDriver } from "../local/queryBuilder.js";
import { codeMail, type SendMail } from "./mail.js";

export interface AccountsConfig {
  /** What Better Auth talks to: a better-sqlite3 database, or D1. */
  database: BetterAuthOptions["database"];
  /** The same database, for the few statements of our own. */
  sql: SqlDriver;
  secret: string;
  /** Null when this server can't send mail: then nobody can sign up or reset a
   *  password by themselves (cli.ts does it for them). */
  sendMail: SendMail | null;
  github?: { clientId: string; clientSecret: string };
  turnstile?: { siteKey: string; secretKey: string };
  /** The header that names the visitor's address, where a proxy sets one. */
  ipHeader?: string;
  /** Keeps work going after the reply (Workers' waitUntil), so how long a reply
   *  takes doesn't tell whether an address has an account. */
  background?: (work: Promise<unknown>) => void;
}

const BASE_PATH = "/api/auth";
/** Set by the handler below, whatever the client sent under this name. */
const IP_HEADER = "x-presio-client-ip";
const MIN_PASSWORD = 8;
const API_TOKEN_MS = 365 * 24 * 60 * 60 * 1000;
/** GoTrue's password hashes, from accounts imported from Presio 3. */
const isBcrypt = (hash: string) => hash.startsWith("$2");

/** The origins sign-in works on: https, or this very machine. */
function accountOrigins(): URL[] {
  const origins = appOrigins.map((o) => new URL(o));
  if (!origins.length) throw new Error("Accounts need PUBLIC_BASE_URLS: the address people open Presio at");
  for (const o of origins) {
    if (o.protocol !== "https:" && o.hostname !== "localhost") {
      throw new Error(`Accounts need https, or people's logins could be read on the way: ${o.origin}`);
    }
  }
  if (new Set(origins.map((o) => o.protocol)).size > 1) throw new Error("PUBLIC_BASE_URLS mixes http and https, which accounts can't");
  return origins;
}

/** Better Auth, set up. Exported for cli.ts; servers use createAccounts. */
export async function createAuth(config: AccountsConfig) {
  const { sql, sendMail } = config;
  const origins = accountOrigins();
  const https = origins[0].protocol === "https:";
  const canSignUp = !!sendMail;

  /** GitHub vouches for this address. If someone else signed up with it and never
   *  confirmed it, their password goes, and the owner takes the account over. */
  const takeOver = async (email: string) => {
    const [user] = await sql.all("SELECT id FROM auth_users WHERE email = ? AND emailVerified = 0", [email]);
    if (!user) return;
    await sql.run("DELETE FROM auth_sessions WHERE userId = ?", [user.id]);
    await sql.run("DELETE FROM auth_accounts WHERE userId = ? AND providerId = 'credential'", [user.id]);
    await sql.run("UPDATE auth_users SET emailVerified = 1 WHERE id = ?", [user.id]);
  };

  /** The hash an imported account came with is replaced once we see its password. */
  const rehash = async (userId: string, password: string) => {
    const [account] = await sql.all("SELECT id, password FROM auth_accounts WHERE userId = ? AND providerId = 'credential'", [userId]);
    if (typeof account?.password !== "string" || !isBcrypt(account.password)) return;
    await sql.run("UPDATE auth_accounts SET password = ? WHERE id = ?", [await hashPassword(password), account.id]);
  };

  const { kysely, databaseType, transaction } = await createKyselyAdapter({ database: config.database });
  if (!kysely || !databaseType) throw new Error("Accounts can't use this database");

  const auth = betterAuth({
    database: kyselyAdapter(kysely, { type: databaseType, transaction }),
    secret: config.secret,
    telemetry: { enabled: false },
    basePath: BASE_PATH,
    baseURL: { allowedHosts: origins.map((o) => o.host), protocol: https ? "https" : "http" },
    trustedOrigins: origins.map((o) => o.origin),
    user: { modelName: "auth_users" },
    session: { modelName: "auth_sessions" },
    account: { modelName: "auth_accounts", updateAccountOnSignIn: false },
    verification: { modelName: "auth_verifications" },
    // What isn't used stays shut. Each of these would confirm an address, or sign
    // someone in, and leave a stranger's password on the account.
    disabledPaths: [
      "/email-otp/verify-email",
      "/email-otp/send-verification-otp",
      "/email-otp/check-verification-otp",
      "/sign-in/email-otp",
      "/forget-password/email-otp",
    ],
    emailAndPassword: {
      enabled: true,
      disableSignUp: !canSignUp,
      requireEmailVerification: true,
      minPasswordLength: MIN_PASSWORD,
      revokeSessionsOnPasswordReset: true,
      password: {
        hash: hashPassword,
        verify: ({ hash, password }) => (isBcrypt(hash) ? bcrypt.compare(password, hash) : verifyPassword({ hash, password })),
      },
    },
    socialProviders: config.github && {
      github: {
        ...config.github,
        async getUserInfo(token) {
          const get = async (path: string) => {
            const res = await fetch(`https://api.github.com${path}`, {
              headers: { Authorization: `Bearer ${token.accessToken}`, "User-Agent": "presio" },
            });
            if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
            return res.json();
          };
          const profile = await get("/user");
          const emails = (await get("/user/emails")) as { email: string; primary: boolean; verified: boolean }[];
          const found = emails.find((e) => e.primary) ?? emails[0];
          if (!found) return null;
          const email = found.email.toLowerCase();
          if (found.verified) await takeOver(email);
          return {
            user: { id: String(profile.id), name: profile.name ?? profile.login, email, emailVerified: found.verified },
            data: profile,
          } as never; // Typed without the id it needs.
        },
      },
    },
    databaseHooks: {
      account: {
        // GitHub is only asked who someone is, so its tokens aren't kept.
        create: { before: async (account) => ({ data: { ...account, accessToken: null, refreshToken: null, idToken: null } }) },
      },
    },
    hooks: {
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-in/email" && ctx.context.newSession) {
          await rehash(ctx.context.newSession.user.id, String(ctx.body.password));
        }
        // The same for an address that has an account already: its owner gets a
        // code to set a new password, and the page can't tell the difference.
        if (ctx.path === "/sign-up/email" && !(ctx.context.returned instanceof Error)) {
          // The list of plugins varies, which hides their endpoints from the types.
          const api = auth.api as unknown as { requestPasswordResetEmailOTP(o: { body: { email: string }; headers?: Headers }): Promise<unknown> };
          await api.requestPasswordResetEmailOTP({ body: { email: String(ctx.body.email) }, headers: ctx.headers });
        }
      }),
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "auth_rate_limits",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 3600, max: 20 },
        "/email-otp/request-password-reset": { window: 3600, max: 20 },
        "/email-otp/reset-password": { window: 600, max: 20 },
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: [IP_HEADER] },
      useSecureCookies: false,
      // No Domain, so the viewer origin, where presenters' plugins run, never gets
      // it (lib/baseUrl.ts); __Host- makes browsers insist on that.
      cookies: {
        session_token: {
          name: https ? "__Host-presio.session" : "presio.session",
          attributes: { secure: https, httpOnly: true, sameSite: "lax", path: "/" },
        },
      },
      ...(config.background ? { backgroundTasks: { handler: config.background } } : {}),
    },
    plugins: [
      bearer(),
      emailOTP({
        otpLength: 6,
        expiresIn: 15 * 60,
        allowedAttempts: 5,
        storeOTP: "hashed",
        async sendVerificationOTP({ email, otp }) {
          if (sendMail) await sendMail(codeMail(email, otp));
        },
      }),
      ...(config.turnstile
        ? [
            captcha({
              provider: "cloudflare-turnstile",
              secretKey: config.turnstile.secretKey,
              endpoints: ["/sign-in/email", "/sign-up/email", "/email-otp/request-password-reset"],
            }),
          ]
        : []),
    ],
  });
  return auth;
}

export function createAccounts(config: AccountsConfig): Accounts {
  accountOrigins(); // Wrong settings stop the server from starting.

  // Set up by the first request, not here: while Cloudflare checks an uploaded
  // Worker by starting it, its database isn't there yet.
  const setUp = async () => {
    const auth = await createAuth(config);
    return { auth, handle: toNodeHandler(auth) };
  };
  let ready: ReturnType<typeof setUp> | undefined;
  const get = () =>
    (ready ??= setUp().catch((err) => {
      ready = undefined;
      throw err;
    }));

  return {
    handler: async (req, res) => {
      const ip = config.ipHeader ? req.get(config.ipHeader) : req.ip;
      if (ip) req.headers[IP_HEADER] = ip;
      else delete req.headers[IP_HEADER];
      await (await get()).handle(req, res);
    },

    async userOf(req) {
      if (!req.headers.cookie && !req.headers.authorization) return null;
      // A plugin on the viewer origin is another site's code on the same *site*, so
      // the browser would send this cookie with a request it makes. It can't fake
      // the Origin that comes with it.
      const headers = fromNodeHeaders(req.headers);
      const reads = req.method === "GET" || req.method === "HEAD";
      if (!reads && req.get("origin") !== baseUrl(req)) headers.delete("cookie");
      const session = await (await get()).auth.api.getSession({ headers });
      return session && { id: session.user.id, email: session.user.email };
    },

    // An ordinary login, so a new password ends it with the others.
    async createToken(userId) {
      const { internalAdapter } = await (await get()).auth.$context;
      const session = await internalAdapter.createSession(userId, false, { expiresAt: new Date(Date.now() + API_TOKEN_MS), userAgent: "API token" });
      return session.token;
    },

    github: !!config.github,
    signUp: !!config.sendMail,
    turnstileSiteKey: config.turnstile?.siteKey,
  };
}

