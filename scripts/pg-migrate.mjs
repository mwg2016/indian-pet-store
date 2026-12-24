#!/usr/bin/env node
// Applies migrations-pg/*.sql to the PostgreSQL database in DATABASE_URL (environment or .dev.vars), inside the
// schema `shop` (DB_ENGINE=postgres). Other schemas of the database, such as the old tables in `public`, are
// not touched.
//
//   npm run db:migrate:pg               apply pending migrations
//   npm run db:migrate:pg -- --status   list applied / pending, change nothing
//
// The first run creates the schema and sets the database's default search_path to "shop, public", so every
// connection (the Worker's through Hyperdrive, DBeaver, psql) finds the store's tables without a prefix and
// the citext type that lives in public.
//
// Each file runs in its own transaction together with its schema_migrations row, so a failing file
// leaves no partial changes. Files are applied in name order and must never be edited once applied
// (a checksum mismatch stops the run). Uses one connection.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { clientOptions, databaseUrl, describeTarget, maskSecrets, PG_SCHEMA, ROOT } from "./lib/pg-env.mjs";

const DIR = join(ROOT, "migrations-pg");
const statusOnly = process.argv.includes("--status");
const url = databaseUrl();
const client = new pg.Client({ ...clientOptions(url), application_name: "petstore-migrate" });

const sha = (s) => createHash("sha256").update(s).digest("hex");

async function main() {
  console.log(`Migrating ${describeTarget(url)}, schema ${PG_SCHEMA}`);
  await client.connect();
  const conn = (await client.query("SELECT current_setting('max_connections')::int AS max, (SELECT COUNT(*)::int FROM pg_stat_activity WHERE backend_type = 'client backend') AS used")).rows[0];
  console.log(`  connections in use on the server: ${conn.used} of ${conn.max}`);
  if (statusOnly && !(await client.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [PG_SCHEMA])).rowCount) {
    console.log(`  schema ${PG_SCHEMA} does not exist yet: every migration is pending.`);
    return;
  }
  await client.query(`CREATE SCHEMA IF NOT EXISTS ${PG_SCHEMA}`);
  await client.query(`SET search_path TO ${PG_SCHEMA}, public`);
  await client.query(`CREATE TABLE IF NOT EXISTS ${PG_SCHEMA}.schema_migrations (
    name TEXT PRIMARY KEY,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  // Two people running migrations at once would otherwise race; the lock ends with the session.
  await client.query("SELECT pg_advisory_lock(hashtext('petstore:schema_migrations'))");

  const applied = new Map((await client.query(`SELECT name, checksum FROM ${PG_SCHEMA}.schema_migrations`)).rows.map((r) => [r.name, r.checksum]));
  const files = readdirSync(DIR).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();
  let pending = 0;
  for (const f of files) {
    const sql = readFileSync(join(DIR, f), "utf8");
    const sum = sha(sql);
    if (applied.has(f)) {
      if (applied.get(f) !== sum) throw new Error(`${f} was changed after it was applied (checksum mismatch). Add a new migration instead.`);
      if (statusOnly) console.log(`  applied  ${f}`);
      continue;
    }
    pending++;
    if (statusOnly) {
      console.log(`  pending  ${f}`);
      continue;
    }
    const t = Date.now();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(`INSERT INTO ${PG_SCHEMA}.schema_migrations (name, checksum, applied_at) VALUES ($1, $2, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`, [f, sum]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error(`${f} failed and was rolled back: ${e.message}${e.position ? ` (at character ${e.position})` : ""}`);
    }
    console.log(`  applied  ${f} (${Date.now() - t} ms)`);
  }
  if (!statusOnly) await setDefaultSearchPath();
  for (const name of applied.keys()) if (!files.includes(name)) console.warn(`  warning: ${name} is recorded as applied but its file is missing`);
  console.log(statusOnly ? `${pending} pending.` : pending ? `Done: ${pending} migration(s) applied.` : "Nothing to apply.");
}

/** New connections to this database look in `shop` first. Needs the database's owner; otherwise set for our role only. */
async function setDefaultSearchPath() {
  const want = `${PG_SCHEMA}, public`;
  const now = (await client.query(
    "SELECT array_to_string(setconfig, ' ') AS c FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase WHERE d.datname = current_database() AND s.setrole IN (0, (SELECT oid FROM pg_roles WHERE rolname = current_user))",
  )).rows.map((r) => r.c).join(" ");
  if (now.includes(`search_path=${PG_SCHEMA}, public`) || now.includes(`search_path=${PG_SCHEMA},public`)) return;
  try {
    await client.query(`DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET search_path = ${want}', current_database()); END $$`);
    console.log(`  default search_path of this database: ${want}`);
  } catch {
    await client.query(`DO $$ BEGIN EXECUTE format('ALTER ROLE CURRENT_USER IN DATABASE %I SET search_path = ${want}', current_database()); END $$`);
    console.log(`  default search_path for this user in this database: ${want}`);
  }
}

main()
  .catch((e) => {
    console.error("Migration failed:", maskSecrets(e.message ?? e, url));
    process.exitCode = 1;
  })
  .finally(() => client.end().catch(() => {}));
