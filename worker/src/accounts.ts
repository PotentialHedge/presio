// Accounts on Workers: D1, Cloudflare's mail service, and secrets set with
// `npx wrangler secret put` (README.md). Off until AUTH_SECRET is set, as on
// pull request previews.

import { env, waitUntil } from "cloudflare:workers";
import { createAccounts } from "../../server/accounts/index.js";
import type { SendMail } from "../../server/accounts/mail.js";
import type { Accounts } from "../../server/auth.js";
import { d1 } from "./storage.js";

const { AUTH_SECRET, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, MAIL_FROM } = process.env;

const sendMail: SendMail = async (mail) => {
  await env.EMAIL.send({ from: { name: "Presio", email: MAIL_FROM! }, ...mail });
};

export const accounts: Accounts | null = AUTH_SECRET
  ? await createAccounts({
      database: env.DB as never,
      sql: d1,
      secret: AUTH_SECRET,
      sendMail: MAIL_FROM ? sendMail : null,
      github: GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET ? { clientId: GITHUB_CLIENT_ID, clientSecret: GITHUB_CLIENT_SECRET } : undefined,
      turnstile: TURNSTILE_SITE_KEY && TURNSTILE_SECRET_KEY ? { siteKey: TURNSTILE_SITE_KEY, secretKey: TURNSTILE_SECRET_KEY } : undefined,
      ipHeader: "cf-connecting-ip",
      background: (work) => waitUntil(work),
    })
  : null;
