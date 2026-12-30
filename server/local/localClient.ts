// Local mode's client (PRESIO_MODE=local, server/local/mode.ts): a SQLite file
// and a directory of PDFs.
import { openLocalDb } from "./db.js";
import { createBucket } from "./blobStore.js";
import { createSqlClient } from "./sqlClient.js";

export const createLocalClient = () => createSqlClient(openLocalDb(), createBucket);
