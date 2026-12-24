#!/usr/bin/env node
// Loads development fixtures (seed/dev-seed.pg.sql) into the PostgreSQL database in DATABASE_URL.
//
//   npm run db:seed            seed an empty database (skips if products already exist)
//   npm run db:seed -- --file seed/other.sql
//
// Runs in one transaction: either the whole seed is loaded or nothing is. Refuses to run when
// ENVIRONMENT=production is set in the shell. Uses one connection.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { clientOptions, databaseUrl, describeTarget, maskSecrets, ROOT } from "./lib/pg-env.mjs";

const fileArg = process.argv.indexOf("--file");
const file = join(ROOT, fileArg > 0 ? process.argv[fileArg + 1] : "seed/dev-seed.pg.sql");
if (process.env.ENVIRONMENT === "production") {
  console.error("Refusing to load development fixtures with ENVIRONMENT=production.");
  process.exit(2);
}
const url = databaseUrl();
const client = new pg.Client({ ...clientOptions(url), application_name: "petstore-seed" });

async function main() {
  console.log(`Seeding ${describeTarget(url)} from ${file.slice(ROOT.length + 1)}`);
  await client.connect();
  const migrated = (await client.query("SELECT to_regclass('public.products') IS NOT NULL AS ok")).rows[0].ok;
  if (!migrated) throw new Error("Tables are missing: run `npm run db:migrate` first.");
  if (fileArg < 0) {
    const n = Number((await client.query("SELECT COUNT(*) AS n FROM products")).rows[0].n);
    if (n > 0) {
      console.log(`Skipped: the database already has ${n} product(s).`);
      return;
    }
  }
  const sql = readFileSync(file, "utf8");
  const t = Date.now();
  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw new Error(`seed failed and was rolled back: ${e.message}${e.position ? ` (at character ${e.position})` : ""}`);
  }
  const counts = (
    await client.query(`SELECT (SELECT COUNT(*) FROM categories) AS categories, (SELECT COUNT(*) FROM products) AS products,
      (SELECT COALESCE(SUM(jsonb_array_length(variants)), 0) FROM products) AS variants, (SELECT COUNT(*) FROM delivery_zone_pincodes) AS pincodes,
      (SELECT COUNT(*) FROM message_templates) AS templates`)
  ).rows[0];
  console.log(`Done in ${Date.now() - t} ms:`, Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", "));
}

main()
  .catch((e) => {
    console.error("Seed failed:", maskSecrets(e.message ?? e, url));
    process.exitCode = 1;
  })
  .finally(() => client.end().catch(() => {}));
