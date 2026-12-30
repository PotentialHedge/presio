import { timingSafeEqual } from "node:crypto";
import type express from "express";

/** Constant-time string comparison for secrets (passphrases, controller
 *  tokens), so a comparison can't leak how many leading characters matched.
 *  Only the length is observable, which an attacker knows anyway. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export interface User {
  id: string;
  email: string;
}

/** Accounts, where a server has them (accounts/index.ts). */
export interface Accounts {
  /** Everything under /api/auth. */
  handler: express.RequestHandler;
  /** Who is signed in, going by this request's cookie or API token. */
  userOf(req: express.Request): Promise<User | null>;
  /** A token for `Authorization: Bearer`, which acts as this user. */
  createToken(userId: string): Promise<string>;
  /** What the page needs to know to offer signing in. */
  github: boolean;
  signUp: boolean;
  turnstileSiteKey?: string;
}

const accountsOf = (req: express.Request): Accounts | null => req.app.locals.accounts ?? null;

/** Whether this server has accounts at all. Without them, holding a deck's
 *  controller token is the only authority there is. */
export const hasAccounts = (req: express.Request): boolean => accountsOf(req) !== null;

/** Who is signed in, or null. Never throws: anonymous callers are fine wherever
 *  this is asked, and the routes that need someone say so. */
export async function currentUser(req: express.Request): Promise<User | null> {
  try {
    return (await accountsOf(req)?.userOf(req)) ?? null;
  } catch (err) {
    console.error("Couldn't look up who is signed in:", err);
    return null;
  }
}
