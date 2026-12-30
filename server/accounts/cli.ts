// Manages accounts from inside the container, for servers that can't send mail:
//
//   npm run account -- set-password someone@example.com
//
// Creates the account if there is none, with its address confirmed, and prints a
// new password. Signs the account out everywhere.

import "dotenv/config";
import { randomBytes } from "node:crypto";
import { openLocalDb } from "../local/db.js";
import { createAuth } from "./index.js";
import { nodeAccountsConfig } from "./node.js";

const [command, address] = process.argv.slice(2);
if (command !== "set-password" || !address?.includes("@")) {
  console.error("usage: npm run account -- set-password <email>");
  process.exit(1);
}
const email = address.toLowerCase();
const { internalAdapter: accounts, password: hasher } = await (await createAuth(nodeAccountsConfig(openLocalDb()))).$context;

const password = randomBytes(12).toString("base64url");
const hash = await hasher.hash(password);
const existing = await accounts.findUserByEmail(email, { includeAccounts: true });
const user = existing?.user ?? (await accounts.createUser({ email, name: "", emailVerified: true }, { method: "admin" }));
if (!user.emailVerified) await accounts.updateUser(user.id, { emailVerified: true });
if (existing?.accounts.some((a) => a.providerId === "credential")) await accounts.updatePassword(user.id, hash);
else await accounts.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: hash });
await accounts.deleteUserSessions(user.id);

console.log(`${existing ? "Updated" : "Created"} ${email}\nPassword: ${password}`);
process.exit(0);
