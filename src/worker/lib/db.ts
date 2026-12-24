/**
 * Database access for the Worker, behind a small API shaped like D1's own:
 * `db.prepare(sql).bind(...).first() / .all() / .run() / .raw()` and `db.batch([...])`. Service code calls the
 * helpers in lib/context.ts.
 *
 * Two databases, chosen by DB_ENGINE (docs/DATABASE_SWITCH.md):
 * - "d1" (default): Cloudflare D1 (SQLite). Schema: migrations/ (`wrangler d1 migrations apply`).
 * - "postgres": PostgreSQL (Aiven), schema `shop`. Schema: migrations-pg/ (`npm run db:migrate:pg`). The same
 *   tables and JSON shapes, so most SQL runs on both. Where the dialects differ, code picks the text with
 *   `pick(db, sqliteSql, postgresSql)` (lib/context.ts); `db.dialect` says which one is in use.
 *
 * What this layer adds to the D1 binding:
 * - Values: undefined → NULL; boolean → 1/0; Date → ISO text; bigint → number; NaN/±Infinity → NULL;
 *   Uint8Array → BLOB. Objects and arrays are rejected (stringify JSON yourself).
 * - Whole numbers (and NULLs) are written into the SQL as literals instead of being bound: D1 binds every JS
 *   number as REAL, which would turn `json_object('n', ?)` into {"n":5.0} and `? / 1000` into a fraction.
 *   Text, fractional numbers and BLOBs stay bound parameters.
 * - D1 accepts at most 100 bound parameters per statement. A statement with more gets all its values written
 *   into the SQL as literals (safely quoted), so `IN (?,?,…)` lists of any length work.
 * - BLOB columns come back from D1 as arrays of numbers; they are returned as Uint8Array.
 *
 * D1 runs every statement of a batch() in one transaction: all commit, or on any error none do.
 * There is no interactive transaction (no BEGIN): use batch() with compare-and-set statements.
 *
 * PostgreSQL (PgDb) keeps the same API and results:
 * - Each value is written into the SQL as a quoted literal ('42', 'it''s', NULL, decode('…','hex')). A quoted
 *   literal has no type of its own, so PostgreSQL takes the type from the context, as SQLite does: `? IS NULL`
 *   needs no cast and a number compared with a TEXT column still matches. `?`/`?N` work as in SQLite.
 *   Never use the jsonb `?`, `?|`, `?&` operators: they would be read as placeholders (use jsonb_exists()).
 * - `LIKE` is sent as `ILIKE`: SQLite's LIKE ignores ASCII case, PostgreSQL's does not.
 * - batch() goes out as one multi-statement query: one round trip and one implicit transaction (all commit,
 *   or on any error none do), and no other query of the invocation runs in between.
 * - Results look like D1's: int8/numeric → number, bool → 1/0, json/jsonb → JSON text, bytea → Uint8Array.
 * - meta.last_row_id: an INSERT into a table with an identity `id` (IDENTITY_ID_TABLES) gets `RETURNING id`
 *   appended; those rows are not put in `results`. meta.changes counts rows written (0 for SELECT).
 * - One connection per invocation, opened on the first query and closed by withDb() after the response and
 *   every waitUntil() task. In the Worker it goes through the Hyperdrive binding (local emulation in
 *   `wrangler dev`), because workerd cannot verify Aiven's own TLS certificate authority.
 */
import { AppError } from "./errors";

/** Which SQL dialect a Db speaks. */
export type Dialect = "sqlite" | "postgres";

export interface DbMeta {
  /** Rows inserted/updated/deleted by the statement (0 for SELECT). */
  changes: number;
  /** For INSERT: the rowid of the last inserted row. */
  last_row_id: number;
  duration: number;
  rows_read: number;
  rows_written: number;
  /** Size of the whole database in bytes after the statement (D1 reports it on every query). */
  size_after: number;
}

export interface DbResult<T = Record<string, unknown>> {
  results: T[];
  success: true;
  meta: DbMeta;
}

export interface DbStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
  bind(...values: unknown[]): DbStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  first<T = unknown>(column: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<DbResult<T>>;
  run<T = Record<string, unknown>>(): Promise<DbResult<T>>;
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]>;
}

export interface Db {
  /** "sqlite" for D1, "postgres" for PostgreSQL: pick the SQL text with pick() (lib/context.ts). */
  readonly dialect: Dialect;
  prepare(sql: string): DbStatement;
  /** All statements in one transaction (all commit or, on any error, none do). */
  batch<T = Record<string, unknown>>(statements: DbStatement[]): Promise<DbResult<T>[]>;
  /** Raw multi-statement SQL without parameters (maintenance only). */
  exec(sql: string): Promise<{ count: number; duration: number }>;
  /** Kept for callers written for a connection-based database; D1 needs no closing. */
  close(): Promise<void>;
  readonly isOpen: boolean;
  /** Stable across invocations for the same database: use it (not the Db object) to key caches. */
  readonly scope: string;
  /** Per-invocation counters, for logging/perf checks. */
  readonly stats: { queries: number; batches: number; rowsRead: number; rowsWritten: number; queryMs: number };
}

export interface DbEnv {
  /** "d1" (default) or "postgres": which database the Worker uses (docs/DATABASE_SWITCH.md). */
  DB_ENGINE?: string;
  /** The D1 database binding (wrangler.jsonc d1_databases). */
  D1?: D1Database;
  /** PostgreSQL through Hyperdrive (wrangler.jsonc hyperdrive; locally the URL comes from DATABASE_URL). */
  HYPERDRIVE?: { connectionString: string; database?: string };
  /** PostgreSQL URL, used when there is no Hyperdrive binding (only works with a publicly trusted certificate). */
  DATABASE_URL?: string;
  /** "1": log query count and rows read/written per invocation (local performance checks). */
  DB_LOG?: string;
}

/** The engine named by DB_ENGINE: "postgres" (also "pg", "postgresql", "aiven") or "d1". */
export function engineOf(env: { DB_ENGINE?: string }): "d1" | "postgres" {
  const v = (env.DB_ENGINE ?? "").trim().toLowerCase();
  if (!v || v === "d1" || v === "sqlite" || v === "cloudflare") return "d1";
  if (v === "postgres" || v === "pg" || v === "postgresql" || v === "aiven") return "postgres";
  throw new AppError("NOT_CONFIGURED", `DB_ENGINE must be "d1" or "postgres", not "${env.DB_ENGINE}"`);
}

/** D1's limit on bound parameters per statement. */
export const MAX_BOUND_PARAMS = 100;

// ── Values ──

/** One value as D1 accepts it. */
export function toD1Value(v: unknown): null | number | string | ArrayBuffer {
  if (v === null || v === undefined) return null;
  switch (typeof v) {
    case "string":
      return v;
    case "number":
      return Number.isFinite(v) ? v : null;
    case "boolean":
      return v ? 1 : 0;
    case "bigint":
      if (v > BigInt(Number.MAX_SAFE_INTEGER) || v < BigInt(Number.MIN_SAFE_INTEGER)) return v.toString();
      return Number(v);
  }
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (v instanceof Uint8Array) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer;
  if (v instanceof ArrayBuffer) return v;
  throw new TypeError(`Unsupported value type for an SQL parameter: ${Array.isArray(v) ? "array" : typeof v}`);
}

function toHex(bytes: Uint8Array) {
  let h = "";
  for (const b of bytes) h += b.toString(16).padStart(2, "0");
  return h;
}

/** One value as an SQLite literal. Negative numbers are parenthesised, so `x -?` cannot become a `--` comment. */
export function sqlLiteral(v: unknown): string {
  const d = toD1Value(v);
  if (d === null) return "NULL";
  if (typeof d === "number") return d < 0 || Object.is(d, -0) ? `(${d})` : String(d);
  if (typeof d === "string") {
    if (d.includes("\u0000")) throw new AppError("VALIDATION_ERROR", "Text values cannot contain NUL characters");
    return `'${d.replace(/'/g, "''")}'`;
  }
  return `X'${toHex(new Uint8Array(d))}'`;
}

/** Whole numbers, booleans and NULLs are written into the SQL; everything else is bound. */
function inlinable(v: unknown) {
  const d = toD1Value(v);
  return d === null || (typeof d === "number" && Number.isSafeInteger(d));
}

/**
 * The statement as sent to D1: whole numbers and NULLs written in as literals, the other values renumbered
 * as ?1, ?2, … (a placeholder used twice keeps one number). With more than 100 values left, all are written in.
 */
export function compileSql(sql: string, params: readonly unknown[]): { sql: string; params: unknown[] } {
  const bound: unknown[] = [];
  const renumber = new Map<number, number>();
  const text = rewritePlaceholders(sql, params, (index) => {
    const v = params[index - 1];
    if (inlinable(v)) return sqlLiteral(v);
    let k = renumber.get(index);
    if (k === undefined) {
      bound.push(v);
      k = bound.length;
      renumber.set(index, k);
    }
    return `?${k}`;
  });
  if (bound.length > MAX_BOUND_PARAMS) return { sql: inlineParams(sql, params), params: [] };
  return { sql: text, params: bound };
}

/** Replaces every placeholder with its value as a literal. */
export function inlineParams(sql: string, params: readonly unknown[]): string {
  return rewritePlaceholders(sql, params, (index) => sqlLiteral(params[index - 1]));
}

/**
 * Calls `emit` for each `?` / `?NNN` placeholder outside string literals, quoted identifiers and comments,
 * and puts its result in the placeholder's place. `?` takes the next number after the largest one used so far
 * (SQLite's rule).
 */
function rewritePlaceholders(sql: string, params: readonly unknown[], emit: (index: number) => string, dialect: Dialect = "sqlite"): string {
  let out = "";
  let i = 0;
  let maxIndex = 0;
  const n = sql.length;
  const pg = dialect === "postgres";
  const value = (index: number) => {
    if (index < 1 || index > params.length) throw new Error(`Wrong number of parameter bindings: placeholder ${index} but ${params.length} value(s) bound`);
    if (index > maxIndex) maxIndex = index;
    return emit(index);
  };
  while (i < n) {
    const ch = sql[i];
    // PostgreSQL: SQLite's LIKE ignores ASCII case, so it becomes ILIKE (a whole word outside quotes).
    if (pg && (ch === "L" || ch === "l") && /^like\b/i.test(sql.slice(i, i + 5)) && !/[\w$]/.test(sql[i - 1] ?? " ")) {
      out += "ILIKE";
      i += 4;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      let k = i + 1;
      while (k < n) {
        if (sql[k] === ch) {
          if (sql[k + 1] === ch) k += 2;
          else break;
        } else k++;
      }
      out += sql.slice(i, k + 1);
      i = k + 1;
      continue;
    }
    // SQLite quotes identifiers with [...]; in PostgreSQL brackets are arrays and subscripts.
    if (ch === "[" && !pg) {
      const k = sql.indexOf("]", i);
      const end = k < 0 ? n : k + 1;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "-" && sql[i + 1] === "-") {
      const k = sql.indexOf("\n", i);
      const end = k < 0 ? n : k;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      const k = sql.indexOf("*/", i + 2);
      const end = k < 0 ? n : k + 2;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "?") {
      const num = /^\?(\d+)/.exec(sql.slice(i, i + 12));
      if (num) {
        out += value(Number(num[1]));
        i += num[0].length;
      } else {
        out += value(maxIndex + 1);
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  // As D1 itself does: values that no placeholder uses are a bug in the caller.
  if (maxIndex !== params.length) throw new Error(`Wrong number of parameter bindings: ${params.length} value(s) bound, ${maxIndex} used`);
  return out;
}

// ── Results ──

function fixRow(row: Record<string, unknown>) {
  for (const k in row) {
    const v = row[k];
    if (Array.isArray(v)) row[k] = Uint8Array.from(v as number[]);
    else if (v instanceof ArrayBuffer) row[k] = new Uint8Array(v);
  }
  return row;
}

function toDbResult<T>(r: D1Result<Record<string, unknown>>): DbResult<T> {
  const m = (r.meta ?? {}) as Partial<D1Meta> & Record<string, unknown>;
  return {
    results: (r.results ?? []).map(fixRow) as T[],
    success: true,
    meta: {
      changes: Number(m.changes ?? 0),
      last_row_id: Number(m.last_row_id ?? 0),
      duration: Number(m.duration ?? 0),
      rows_read: Number(m.rows_read ?? 0),
      rows_written: Number(m.rows_written ?? 0),
      size_after: Number(m.size_after ?? 0),
    },
  };
}

// ── Implementation ──

class D1Stmt implements DbStatement {
  constructor(
    private readonly db: D1Db,
    readonly sql: string,
    readonly params: readonly unknown[] = [],
  ) {}
  bind(...values: unknown[]): DbStatement {
    return new D1Stmt(this.db, this.sql, values);
  }
  /** The D1 statement (see compileSql). */
  toD1(): D1PreparedStatement {
    if (!this.params.length) return this.db.d1.prepare(this.sql);
    const c = compileSql(this.sql, this.params);
    const s = this.db.d1.prepare(c.sql);
    return c.params.length ? s.bind(...c.params.map(toD1Value)) : s;
  }
  async all<T = Record<string, unknown>>(): Promise<DbResult<T>> {
    return this.db.track(() => this.toD1().all<Record<string, unknown>>()).then((r) => toDbResult<T>(r));
  }
  async run<T = Record<string, unknown>>(): Promise<DbResult<T>> {
    return this.all<T>();
  }
  async first<T = unknown>(column?: string): Promise<T | null> {
    const r = await this.all<Record<string, unknown>>();
    const row = r.results[0];
    if (!row) return null;
    return (column === undefined ? row : (row[column] ?? null)) as T;
  }
  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const r = await this.all<Record<string, unknown>>();
    const rows = r.results.map((row) => Object.values(row));
    if (options?.columnNames) rows.unshift(Object.keys(r.results[0] ?? {}));
    return rows as T[];
  }
}

export class D1Db implements Db {
  readonly dialect = "sqlite" as const;
  readonly stats = { queries: 0, batches: 0, rowsRead: 0, rowsWritten: 0, queryMs: 0 };
  readonly isOpen = false;
  constructor(
    readonly d1: D1Database,
    readonly scope = "d1",
  ) {}

  prepare(sql: string): DbStatement {
    return new D1Stmt(this, sql);
  }

  async track(fn: () => Promise<D1Result<Record<string, unknown>>>) {
    const t = Date.now();
    this.stats.queries++;
    try {
      const r = await fn();
      this.stats.rowsRead += Number(r.meta?.rows_read ?? 0);
      this.stats.rowsWritten += Number(r.meta?.rows_written ?? 0);
      return r;
    } finally {
      this.stats.queryMs += Date.now() - t;
    }
  }

  async batch<T = Record<string, unknown>>(statements: DbStatement[]): Promise<DbResult<T>[]> {
    if (!statements.length) return [];
    const d1 = statements.map((s) => {
      if (!(s instanceof D1Stmt)) throw new TypeError("batch() takes statements from db.prepare()");
      return s.toD1();
    });
    const t = Date.now();
    this.stats.batches++;
    this.stats.queries += statements.length;
    try {
      const rs = await this.d1.batch<Record<string, unknown>>(d1);
      for (const r of rs) {
        this.stats.rowsRead += Number(r.meta?.rows_read ?? 0);
        this.stats.rowsWritten += Number(r.meta?.rows_written ?? 0);
      }
      return rs.map((r) => toDbResult<T>(r));
    } finally {
      this.stats.queryMs += Date.now() - t;
    }
  }

  async exec(sql: string) {
    const r = await this.d1.exec(sql);
    return { count: r.count, duration: r.duration };
  }

  async close() {}
}

// ── PostgreSQL ──

/** Tables whose `id` is an identity column (migrations-pg): an INSERT into them reports meta.last_row_id. */
export const IDENTITY_ID_TABLES = new Set([
  "users", "oauth_grants", "customers", "customer_groups", "saved_segments", "consent_events", "categories", "products",
  "inventory_batches", "inventory_movements", "reminder_rules", "delivery_zones", "delivery_slots", "discount_codes",
  "orders", "order_items", "order_events", "discount_redemptions", "payments", "refunds", "prescriptions", "reminders",
  "message_templates", "whatsapp_conversations", "messages", "campaigns", "campaign_recipients", "outbox_jobs",
  "webhook_events", "otp_codes", "approval_requests", "audit_logs", "site_sections", "nav_links", "product_collections",
  "attributes", "attribute_options",
]);

/** One value as a PostgreSQL literal. Numbers are quoted too, so their type comes from the context (see the top). */
export function pgLiteral(v: unknown): string {
  const d = toD1Value(v);
  if (d === null) return "NULL";
  if (typeof d === "number") return `'${d}'`;
  if (typeof d === "string") {
    if (d.includes("\u0000")) throw new AppError("VALIDATION_ERROR", "Text values cannot contain NUL characters");
    const q = d.replace(/'/g, "''");
    // E'…' with doubled backslashes reads the same whatever standard_conforming_strings is set to.
    return d.includes("\\") ? `E'${q.replace(/\\/g, "\\\\")}'` : `'${q}'`;
  }
  return `decode('${toHex(new Uint8Array(d))}', 'hex')`;
}

/** The statement as sent to PostgreSQL: values written in as literals, LIKE as ILIKE, no trailing semicolon. */
export function compilePg(sql: string, params: readonly unknown[]): string {
  const text = rewritePlaceholders(sql, params, (index) => pgLiteral(params[index - 1]), "postgres");
  return text.replace(/[\s;]+$/, "");
}

/** `INSERT INTO <table> …` into an identity table, without RETURNING: the table, else null. */
function autoReturningTable(sql: string): string | null {
  const m = /^\s*INSERT\s+INTO\s+"?(\w+)"?/i.exec(sql);
  if (!m || !IDENTITY_ID_TABLES.has(m[1].toLowerCase())) return null;
  return /\bRETURNING\b/i.test(sql) ? null : m[1];
}

/** One statement's result as a connection returns it. */
export interface PgRawResult {
  rows: Record<string, unknown>[];
  /** Rows inserted/updated/deleted (0 for SELECT). */
  changes: number;
}

/** What PgDb needs from a connection: node-postgres in the Worker and scripts, PGlite in tests. */
export interface PgConnection {
  /** Runs one or more `;`-separated statements as one simple query (one implicit transaction): one result each. */
  query(sql: string): Promise<PgRawResult[]>;
  close(): Promise<void>;
}

/** Type parsers (by type OID) that make PostgreSQL results look like D1's. Shared with the scripts and tests. */
export const PG_PARSERS: Record<number, (v: string) => unknown> = {
  16: (v) => (v === "t" || v === "true" ? 1 : 0), // bool → 1/0
  20: Number, // int8
  1700: Number, // numeric (SUM, AVG)
  114: (v) => v, // json → text
  3802: (v) => v, // jsonb → text
  1082: (v) => v, // date
  1114: (v) => v, // timestamp
  1184: (v) => v, // timestamptz
};

class PgStmt implements DbStatement {
  constructor(
    private readonly db: PgDb,
    readonly sql: string,
    readonly params: readonly unknown[] = [],
  ) {}
  bind(...values: unknown[]): DbStatement {
    return new PgStmt(this.db, this.sql, values);
  }
  /** The SQL to send, and whether `RETURNING id` was added for meta.last_row_id. */
  compiled(): { sql: string; added: boolean } {
    const sql = compilePg(this.sql, this.params);
    const added = autoReturningTable(sql) !== null;
    return { sql: added ? `${sql} RETURNING id` : sql, added };
  }
  async all<T = Record<string, unknown>>(): Promise<DbResult<T>> {
    const c = this.compiled();
    const [r] = await this.db.run([c.sql]);
    return pgResult<T>(r, c.added);
  }
  async run<T = Record<string, unknown>>(): Promise<DbResult<T>> {
    return this.all<T>();
  }
  async first<T = unknown>(column?: string): Promise<T | null> {
    const r = await this.all<Record<string, unknown>>();
    const row = r.results[0];
    if (!row) return null;
    return (column === undefined ? row : (row[column] ?? null)) as T;
  }
  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const r = await this.all<Record<string, unknown>>();
    const rows = r.results.map((row) => Object.values(row));
    if (options?.columnNames) rows.unshift(Object.keys(r.results[0] ?? {}));
    return rows as T[];
  }
}

function pgResult<T>(r: PgRawResult | undefined, addedReturning: boolean): DbResult<T> {
  const rows = (r?.rows ?? []).map(fixRow);
  const lastId = rows.length && rows[rows.length - 1].id != null ? Number(rows[rows.length - 1].id) : 0;
  return {
    results: (addedReturning ? [] : rows) as T[],
    success: true,
    meta: { changes: r?.changes ?? 0, last_row_id: lastId, duration: 0, rows_read: 0, rows_written: 0, size_after: 0 },
  };
}

/** PostgreSQL behind the Db API: one connection, opened on first use, queries one after another. */
export class PgDb implements Db {
  readonly dialect = "postgres" as const;
  readonly stats = { queries: 0, batches: 0, rowsRead: 0, rowsWritten: 0, queryMs: 0 };
  private conn: Promise<PgConnection> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly connect: () => Promise<PgConnection>,
    readonly scope = "postgres",
  ) {}

  get isOpen() {
    return this.conn !== null;
  }

  prepare(sql: string): DbStatement {
    return new PgStmt(this, sql);
  }

  /** Sends the statements as one query (one round trip, one transaction); one result per statement. */
  run(statements: string[]): Promise<PgRawResult[]> {
    const job = this.queue.then(async () => {
      const t = Date.now();
      this.stats.queries += statements.length;
      try {
        if (!this.conn) {
          this.conn = this.connect();
          this.conn.catch(() => (this.conn = null));
        }
        const c = await this.conn;
        return await c.query(statements.join(";\n"));
      } finally {
        this.stats.queryMs += Date.now() - t;
      }
    });
    this.queue = job.catch(() => {});
    return job;
  }

  async batch<T = Record<string, unknown>>(statements: DbStatement[]): Promise<DbResult<T>[]> {
    if (!statements.length) return [];
    const compiled = statements.map((s) => {
      if (!(s instanceof PgStmt)) throw new TypeError("batch() takes statements from db.prepare()");
      return s.compiled();
    });
    this.stats.batches++;
    const rs = await this.run(compiled.map((c) => c.sql));
    return compiled.map((c, i) => pgResult<T>(rs[i], c.added));
  }

  async exec(sql: string) {
    const t = Date.now();
    const rs = await this.run([sql]);
    return { count: rs.length, duration: Date.now() - t };
  }

  /** Closes the connection once queued queries are done; a later query opens a new one. */
  async close() {
    await this.queue;
    const c = this.conn;
    this.conn = null;
    if (c) await (await c.catch(() => null))?.close().catch(() => {});
  }
}

/** A node-postgres connection (Worker and scripts). `pg` is loaded only when PostgreSQL is used. */
export async function nodePgConnection(connectionString: string, extra: Record<string, unknown> = {}): Promise<PgConnection> {
  const pg = await import("pg");
  const Client = (pg as any).Client ?? (pg as any).default.Client;
  const client = new Client({
    connectionString,
    application_name: "petstore-worker",
    types: { getTypeParser: (oid: number, format?: string) => PG_PARSERS[oid] ?? (pg as any).types?.getTypeParser?.(oid, format) ?? (pg as any).default.types.getTypeParser(oid, format) },
    ...extra,
  });
  await client.connect();
  return {
    async query(sql) {
      const r = await client.query(sql);
      return (Array.isArray(r) ? r : [r]).map((x: any) => ({
        rows: x.rows ?? [],
        changes: /^(INSERT|UPDATE|DELETE|MERGE)$/.test(x.command ?? "") ? Number(x.rowCount ?? 0) : 0,
      }));
    },
    close: () => client.end(),
  };
}

/** Used when no database is bound: fails on first use with a clear message. */
class MissingDb implements Db {
  readonly dialect = "sqlite" as const;
  readonly scope = "none";
  readonly isOpen = false;
  readonly stats = { queries: 0, batches: 0, rowsRead: 0, rowsWritten: 0, queryMs: 0 };
  constructor(private readonly message = "Database is not configured: add the D1 binding in wrangler.jsonc (d1_databases, binding \"D1\"). See docs/DEPLOYMENT.md") {}
  private fail(): never {
    throw new AppError("NOT_CONFIGURED", this.message);
  }
  prepare(sql: string): DbStatement {
    const self = this;
    const st: DbStatement = {
      sql,
      params: [],
      bind: () => st,
      first: (() => self.fail()) as any,
      all: () => self.fail(),
      run: () => self.fail(),
      raw: () => self.fail(),
    };
    return st;
  }
  batch(): Promise<never> {
    this.fail();
  }
  exec(): Promise<never> {
    this.fail();
  }
  async close() {}
}

/** The database name in wrangler.jsonc's placeholder HYPERDRIVE localConnectionString. */
export const HYPERDRIVE_PLACEHOLDER_DB = "not-configured";

export function createDb(env: DbEnv): Db {
  if (engineOf(env) === "postgres") {
    // wrangler.jsonc's placeholder binding: `npm run dev:worker` replaces it with DATABASE_URL from .dev.vars.
    const placeholder = env.HYPERDRIVE?.database === HYPERDRIVE_PLACEHOLDER_DB;
    const url = placeholder ? undefined : (env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL);
    if (!url) return new MissingDb("DB_ENGINE=postgres: start the Worker with `npm run dev:worker`, which points the HYPERDRIVE binding at DATABASE_URL in .dev.vars. See docs/DATABASE_SWITCH.md");
    return new PgDb(() => nodePgConnection(url), "postgres");
  }
  return env.D1 ? new D1Db(env.D1) : new MissingDb();
}

/**
 * Runs one invocation with `env.DB` set (and logs query stats when DB_LOG=1). With PostgreSQL the connection is
 * closed after the handler and every ctx.waitUntil() task it started have finished.
 */
export async function withDb<E extends DbEnv & { DB: Db }, R>(
  env: E,
  ctx: ExecutionContext,
  handler: (env: E, ctx: ExecutionContext) => Promise<R>,
  label = "",
): Promise<R> {
  const db = createDb(env);
  const started = Date.now();
  const pending: Promise<unknown>[] = [];
  const track = (p: Promise<unknown>) => {
    pending.push(p);
    ctx.waitUntil(p);
  };
  const c: ExecutionContext =
    db.dialect === "postgres"
      ? new Proxy(ctx, {
          get(target, key) {
            if (key === "waitUntil") return track;
            const v = Reflect.get(target, key, target);
            return typeof v === "function" ? v.bind(target) : v;
          },
        })
      : ctx;
  try {
    return await handler({ ...env, DB: db }, c);
  } finally {
    if (db.dialect === "postgres") {
      ctx.waitUntil(
        (async () => {
          for (let seen = -1; seen !== pending.length; ) {
            seen = pending.length;
            await Promise.allSettled(pending.slice());
          }
          await db.close();
        })(),
      );
    }
    if (env.DB_LOG === "1" && db.stats.queries) {
      const s = db.stats;
      console.log(`db ${label} engine=${db.dialect} queries=${s.queries} batches=${s.batches} rows_read=${s.rowsRead} rows_written=${s.rowsWritten} query=${s.queryMs}ms total=${Date.now() - started}ms`);
    }
  }
}
