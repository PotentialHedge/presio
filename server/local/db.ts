// Opens local mode's SQLite database and brings it up to the current schema, the
// migrations in server/migrations/ (which D1 on Workers uses too).
import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { localDbPath } from "./paths.js";
import type { SqlDriver } from "./queryBuilder.js";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../migrations");

// Ordered schema migrations. Append only — never edit, rename or reorder a file
// that has shipped, or databases created by an earlier release will disagree with
// ones created by a later one. `PRAGMA user_version` records how many have been
// applied, so a self-hoster's /data volume converges on the current schema
// whichever release it was created by.
const MIGRATIONS = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => fs.readFileSync(path.join(MIGRATIONS_DIR, f), "utf8"));

// Copy the database aside before the first schema change is applied to it, so a
// migration that goes wrong on someone's production volume is recoverable by
// swapping the file back rather than by restoring a backup they may not have.
// Checkpointing first folds the WAL into the main file, which is what makes a
// plain file copy a complete one.
function backupBeforeMigrating(db: Database.Database, dbPath: string, from: number): void {
  const dest = `${dbPath}.bak-v${from}`;
  db.pragma("wal_checkpoint(TRUNCATE)");
  fs.copyFileSync(dbPath, dest);
  console.log(`[local] backed up ${path.basename(dbPath)} to ${path.basename(dest)} before migrating`);
}

function migrate(db: Database.Database, dbPath: string, isNewDb: boolean): void {
  const current = db.pragma("user_version", { simple: true }) as number;

  if (current > MIGRATIONS.length) {
    // The volume was last used by a newer release. Running the older schema
    // against it would half-work and corrupt data in ways that surface much
    // later, so refuse instead — downgrades are not supported.
    throw new Error(
      `[local] ${dbPath} is at schema version ${current}, but this build only knows ` +
        `${MIGRATIONS.length}. It was created by a newer version of Presio; ` +
        `upgrade the image back, or start from a fresh data directory.`,
    );
  }

  if (current === MIGRATIONS.length) return;

  if (!isNewDb) backupBeforeMigrating(db, dbPath, current);

  for (let version = current; version < MIGRATIONS.length; version++) {
    const sql = MIGRATIONS[version];
    // Each step commits with its own user_version bump, so an interrupted
    // upgrade resumes at the right place rather than replaying applied steps.
    db.exec(`begin; ${sql}\n; pragma user_version = ${version + 1}; commit;`);
    if (!isNewDb) console.log(`[local] applied schema migration ${version + 1}`);
  }
}

export interface LocalDb {
  sqlite: Database.Database;
  driver: SqlDriver;
}

export function openLocalDb(): LocalDb {
  const dbPath = localDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const isNewDb = !fs.existsSync(dbPath);
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  migrate(db, dbPath, isNewDb);
  const driver: SqlDriver = {
    all: (sql, params) => db.prepare(sql).all(...params) as Record<string, unknown>[],
    run: (sql, params) => db.prepare(sql).run(...params).changes,
  };
  return { sqlite: db, driver };
}
