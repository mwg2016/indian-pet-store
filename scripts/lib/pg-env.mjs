// Shared by scripts/pg-migrate.mjs and scripts/pg-seed.mjs (Node only, never bundled into the Worker).
// Reads DATABASE_URL from the environment or from .dev.vars, and builds node-postgres options
// without ever printing the URL (it contains the database password).
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
