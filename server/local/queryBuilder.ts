// A tiny reimplementation of the slice of the supabase-js query builder that
// the routes actually call (see server/test/fakeDb.ts for the in-memory
// equivalent used by tests) — .select/.insert/.update/.upsert with
// .eq/.neq/.gt/.lt/.in filters and an optional .single(), backed by a real
// SQLite database instead of an in-memory array: better-sqlite3 in local mode,
// D1 on Workers (worker/src/storage.ts). Values are always
// bound as parameters; table and column names are interpolated, which is only
// safe because every one of them is a literal in our own route code. Never
// pass a caller-supplied string as a table or column name.

/** The database underneath: throws, or rejects, when a statement fails. */
export interface SqlDriver {
  all(sql: string, params: unknown[]): Record<string, unknown>[] | Promise<Record<string, unknown>[]>;
  /** Returns how many rows changed. */
  run(sql: string, params: unknown[]): number | Promise<number>;
}

type Op = "eq" | "neq" | "gt" | "lt" | "in";
interface Filter {
  col: string;
  op: Op;
  val: unknown;
}

// SQLite has no boolean type; better-sqlite3 stores/returns 0 and 1. Columns
// listed here are converted to/from JS booleans so callers doing `=== false`
// or JSON-serializing the row see real booleans, which is
// what the routes and the client expect.
const BOOL_COLUMNS = new Set(["local"]);

function toSqlValue(col: string, val: unknown): unknown {
  if (BOOL_COLUMNS.has(col)) return val ? 1 : 0;
  return val;
}

function fromSqlRow<T extends Record<string, unknown>>(row: T): T {
  const out = { ...row };
  for (const col of BOOL_COLUMNS) {
    if (col in out) out[col as keyof T] = Boolean(out[col]) as T[keyof T];
  }
  return out;
}

// Postgres unique-violation SQLSTATE. The session-code insert helpers retry on
// this specific code (routes/sessions/, lib/presentHandoff.ts), so a SQLite
// constraint failure has to surface as the same code or a code collision turns
// into a 500 instead of a retry with a fresh code.
const UNIQUE_VIOLATION = "23505";

function toPostgrestError(err: unknown): { message: string; code?: string } {
  const message = (err as Error).message;
  // SQLite's own words for a unique or primary key violation, which D1 passes on
  // inside a message of its own.
  if (message.includes("UNIQUE constraint failed")) {
    return { message, code: UNIQUE_VIOLATION };
  }
  return { message };
}

/** Rows are untyped: callers name the columns they read. */
export interface QueryResult {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
  error: { message: string; code?: string } | null;
  /** Rows counted (select) or changed (update). */
  count?: number;
}

export interface UpsertOptions {
  onConflict?: string;
  ignoreDuplicates?: boolean;
}

type Kind = "select" | "insert" | "update" | "upsert" | "delete";

export class LocalQuery implements PromiseLike<QueryResult> {
  private filters: Filter[] = [];
  private wantSingle = false;
  private wantCount = false;
  private selectCols = "*";
  private orderBy = "";

  constructor(
    private db: SqlDriver,
    private table: string,
    private kind: Kind,
    private payload?: Record<string, unknown> | Record<string, unknown>[],
    private upsertOpts?: UpsertOptions
  ) {}

  select(cols?: string, opts?: { count?: string; head?: boolean }): this {
    if (cols) this.selectCols = cols;
    if (opts?.count === "exact") this.wantCount = true;
    return this;
  }
  eq(col: string, val: unknown): this {
    this.filters.push({ col, op: "eq", val });
    return this;
  }
  neq(col: string, val: unknown): this {
    this.filters.push({ col, op: "neq", val });
    return this;
  }
  gt(col: string, val: unknown): this {
    this.filters.push({ col, op: "gt", val });
    return this;
  }
  lt(col: string, val: unknown): this {
    this.filters.push({ col, op: "lt", val });
    return this;
  }
  in(col: string, val: unknown[]): this {
    this.filters.push({ col, op: "in", val });
    return this;
  }
  order(col: string, { ascending = true } = {}): this {
    this.orderBy = `ORDER BY ${col} ${ascending ? "ASC" : "DESC"}`;
    return this;
  }
  single(): this {
    this.wantSingle = true;
    return this;
  }

  private whereClause(): { sql: string; params: unknown[] } {
    if (!this.filters.length) return { sql: "", params: [] };
    const parts: string[] = [];
    const params: unknown[] = [];
    const sqlOp: Record<Exclude<Op, "in">, string> = { eq: "=", neq: "!=", gt: ">", lt: "<" };
    for (const f of this.filters) {
      if (f.op === "in") {
        const vals = f.val as unknown[];
        if (!vals.length) {
          parts.push("0"); // IN () matches nothing
          continue;
        }
        parts.push(`${f.col} IN (${vals.map(() => "?").join(",")})`);
        params.push(...vals.map((v) => toSqlValue(f.col, v)));
      } else {
        parts.push(`${f.col} ${sqlOp[f.op]} ?`);
        params.push(toSqlValue(f.col, f.val));
      }
    }
    return { sql: `WHERE ${parts.join(" AND ")}`, params };
  }

  private async run(): Promise<QueryResult> {
    try {
      if (this.kind === "insert") {
        const rows = Array.isArray(this.payload) ? this.payload : [this.payload as Record<string, unknown>];
        for (const row of rows) {
          const cols = Object.keys(row);
          await this.db.run(
            `INSERT INTO ${this.table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`,
            cols.map((c) => toSqlValue(c, row[c]))
          );
        }
        return { data: null, error: null };
      }

      if (this.kind === "upsert") {
        const row = this.payload as Record<string, unknown>;
        const cols = Object.keys(row);
        const conflictCol = this.upsertOpts?.onConflict ?? cols[0];
        const updateCols = cols.filter((c) => c !== conflictCol);
        const action =
          this.upsertOpts?.ignoreDuplicates || !updateCols.length
            ? "DO NOTHING"
            : `DO UPDATE SET ${updateCols.map((c) => `${c} = excluded.${c}`).join(", ")}`;
        await this.db.run(
          `INSERT INTO ${this.table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")}) ` +
            `ON CONFLICT (${conflictCol}) ${action}`,
          cols.map((c) => toSqlValue(c, row[c]))
        );
        return { data: null, error: null };
      }

      const { sql: where, params } = this.whereClause();

      if (this.kind === "update") {
        const row = this.payload as Record<string, unknown>;
        const cols = Object.keys(row);
        const set = cols.map((c) => `${c} = ?`).join(", ");
        const count = await this.db.run(`UPDATE ${this.table} SET ${set} ${where}`, [
          ...cols.map((c) => toSqlValue(c, row[c])),
          ...params,
        ]);
        return { data: null, error: null, count };
      }

      if (this.kind === "delete") {
        await this.db.run(`DELETE FROM ${this.table} ${where}`, params);
        return { data: null, error: null };
      }

      // select
      if (this.wantCount) {
        const [row] = await this.db.all(`SELECT COUNT(*) as c FROM ${this.table} ${where}`, params);
        return { data: null, error: null, count: row.c as number };
      }
      const colSql = this.selectCols === "*" ? "*" : this.selectCols;
      const rows = (await this.db.all(`SELECT ${colSql} FROM ${this.table} ${where} ${this.orderBy}`, params)).map(fromSqlRow);
      if (this.wantSingle) {
        return rows.length ? { data: rows[0], error: null } : { data: null, error: { message: "No rows found" } };
      }
      return { data: rows, error: null };
    } catch (err) {
      return { data: null, error: toPostgrestError(err) };
    }
  }

  then<R1 = QueryResult, R2 = never>(
    onfulfilled?: ((value: QueryResult) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null
  ): PromiseLike<R1 | R2> {
    return this.run().then(onfulfilled, onrejected);
  }
}
