// Accounts on a Node server, configured from the environment:
//
//   PRESIO_AUTH=on            has accounts (off by default)
//   PUBLIC_BASE_URLS          where Presio is reached, over https
//   SMTP_URL, MAIL_FROM       to send codes; without them only cli.ts makes accounts
//   GITHUB_CLIENT_ID/_SECRET  "Continue with GitHub"
//   TURNSTILE_SITE_KEY/_SECRET_KEY   Cloudflare's check against bots
//   PRESIO_IP_HEADER          the header a proxy names the visitor's address in
//   AUTH_SECRET               signs logins; made up and kept in the data folder if unset

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import nodemailer from "nodemailer";
import { localDbPath } from "../local/paths.js";
import type { LocalDb } from "../local/db.js";
import type { AccountsConfig } from "./index.js";
import type { SendMail } from "./mail.js";

const env = (name: string): string => process.env[name]?.trim() ?? "";

function pair(a: string, b: string): [string, string] | null {
  const [x, y] = [env(a), env(b)];
  if (!!x !== !!y) throw new Error(`Set both ${a} and ${b}, or neither`);
  return x ? [x, y] : null;
}

function secret(): string {
  if (env("AUTH_SECRET")) return env("AUTH_SECRET");
  const file = path.join(path.dirname(localDbPath()), "auth-secret");
  if (!fs.existsSync(file)) fs.writeFileSync(file, randomBytes(32).toString("hex"), { mode: 0o600 });
  return fs.readFileSync(file, "utf8").trim();
}

function smtp(): SendMail | null {
  const config = pair("SMTP_URL", "MAIL_FROM");
  if (!config) return null;
  const transport = nodemailer.createTransport(config[0]);
  return async (mail) => void (await transport.sendMail({ ...mail, from: config[1] }));
}

export function nodeAccountsConfig(db: LocalDb): AccountsConfig {
  const github = pair("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET");
  const turnstile = pair("TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY");
  return {
    database: db.sqlite,
    sql: db.driver,
    secret: secret(),
    sendMail: smtp(),
    github: github ? { clientId: github[0], clientSecret: github[1] } : undefined,
    turnstile: turnstile ? { siteKey: turnstile[0], secretKey: turnstile[1] } : undefined,
    ipHeader: env("PRESIO_IP_HEADER") || undefined,
    background: (work) => void work,
  };
}
