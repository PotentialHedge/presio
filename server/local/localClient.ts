// Local mode's client (PRESIO_MODE=local, server/local/mode.ts): a SQLite file
// and a directory of PDFs.
import type { SqlDriver } from "./queryBuilder.js";
import { createBucket } from "./blobStore.js";
import { createSqlClient } from "./sqlClient.js";

export const createLocalClient = (driver: SqlDriver) => createSqlClient(driver, createBucket);
