// Shared by the PostgreSQL scripts (pg-migrate, pg-seed, copy-db, staff-password, hyperdrive-create; Node only,
// never bundled into the Worker). Reads DATABASE_URL from the environment or from .dev.vars, and builds
// node-postgres options without ever printing the URL (it contains the database password).
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The PostgreSQL schema that holds the store's tables (DB_ENGINE=postgres). `public` keeps the old layout. */
export const PG_SCHEMA = "shop";

/** Minimal .dev.vars / .env parser: KEY=value lines, # comments, optional surrounding quotes. */
export function readVarsFile(path) {
  const out = {};
  if (!existsSync(path)) return out;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || line.trimStart().startsWith("#")) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

export function databaseUrl() {
  const url = process.env.DATABASE_URL || readVarsFile(resolve(ROOT, ".dev.vars")).DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set (environment variable or .dev.vars).");
    process.exit(2);
  }
  return url;
}

/** e.g. "database 'mydb' on ***.example.com:5432": enough to see where we are, nothing secret. */
export function describeTarget(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.split(".");
    const shortHost = host.length > 2 ? `***.${host.slice(-2).join(".")}` : "***";
    return `database '${decodeURIComponent(u.pathname.slice(1))}' on ${shortHost}:${u.port || 5432}`;
  } catch {
    return "database (unparseable URL)";
  }
}

/** Replaces the password and host of any URL-looking text in an error before it is printed. */
export function maskSecrets(text, url) {
  let s = String(text);
  try {
    const u = new URL(url);
    if (u.password) s = s.split(decodeURIComponent(u.password)).join("***").split(u.password).join("***");
    if (u.hostname) s = s.split(u.hostname).join("<db-host>");
  } catch {
    /* ignore */
  }
  return s.replace(/postgres(ql)?:\/\/[^\s'"]+/g, "postgres://***");
}

/**
 * node-postgres client options. libpq semantics for sslmode: `require` encrypts but does not verify
 * the server certificate (Aiven uses its own per-project CA). Set DATABASE_CA_CERT to the path of the
 * CA file from the Aiven console to verify it (equivalent to verify-full).
 */
export function clientOptions(url) {
  const u = new URL(url);
  const sslmode = u.searchParams.get("sslmode") ?? "prefer";
  for (const k of ["sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"]) u.searchParams.delete(k);
  const caPath = process.env.DATABASE_CA_CERT || readVarsFile(resolve(ROOT, ".dev.vars")).DATABASE_CA_CERT;
  let ssl = false;
  if (caPath) ssl = { ca: readFileSync(resolve(ROOT, caPath), "utf8"), rejectUnauthorized: true };
  else if (sslmode === "verify-full" || sslmode === "verify-ca") ssl = { rejectUnauthorized: true };
  else if (sslmode !== "disable") ssl = { rejectUnauthorized: false };
  return { connectionString: u.toString(), ssl, connectionTimeoutMillis: 15_000, application_name: "petstore-scripts" };
}

/** The database the Worker runs on locally: DB_ENGINE from the environment or .dev.vars ("d1" when unset). */
export function dbEngine() {
  return String(process.env.DB_ENGINE || readVarsFile(resolve(ROOT, ".dev.vars")).DB_ENGINE || "d1").trim().toLowerCase();
}

/** `?` placeholders outside quoted text → $1, $2 … (node-postgres numbers its parameters). */
export function numberParams(sql) {
  let n = 0;
  let quoted = false;
  let out = "";
  for (const ch of sql) {
    if (ch === "'") quoted = !quoted;
    out += ch === "?" && !quoted ? `$${++n}` : ch;
  }
  return out;
}

/**
 * The store's tables in PostgreSQL (schema `shop`) with the same { all, batch, close } shape as openD1() in
 * scripts/lib/d1.mjs, so one script works on either database: `?` placeholders, batch() = one transaction.
 * One connection. Stops with a clear message when the tables are not there yet.
 */
export async function openPostgres(url = databaseUrl()) {
  const client = new pg.Client({ ...clientOptions(url), application_name: "petstore-scripts" });
  await client.connect();
  try {
    if (!(await client.query("SELECT to_regclass($1) AS t", [`${PG_SCHEMA}.users`])).rows[0].t) {
      throw new Error(`The store's tables are not in schema ${PG_SCHEMA} yet: run \`npm run db:migrate:pg\` first.`);
    }
    await client.query(`SET search_path TO ${PG_SCHEMA}, public`);
  } catch (e) {
    await client.end().catch(() => {});
    throw e;
  }
  const run = (sql, params) => client.query(numberParams(sql), params);
  return {
    async all(sql, ...params) {
      return (await run(sql, params)).rows;
    },
    async batch(list) {
      await client.query("BEGIN");
      try {
        const out = [];
        for (const [sql, ...params] of list) {
          const r = await run(sql, params);
          out.push({ results: r.rows ?? [], changes: r.rowCount ?? 0 });
        }
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      }
    },
    close: () => client.end(),
  };
}
