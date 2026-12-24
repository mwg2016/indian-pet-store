#!/usr/bin/env node
// Copies the store's data between the two databases the Worker can run on (DB_ENGINE):
//
//   npm run db:copy -- --to postgres             local D1 (.wrangler/state)  →  PostgreSQL schema `shop` (DATABASE_URL)
//   npm run db:copy -- --to d1                   PostgreSQL schema `shop`     →  local D1
//   … --dry-run                                  read both sides, print the plan, write nothing
//   … --replace                                  (--to postgres only) empty the schema's tables first
//   … --persist-to <dir>                         another local D1 state folder (a test copy)
//
// Both databases have the same tables, columns and JSON shapes (migrations/ and migrations-pg/), so rows are
// copied as they are, ids included. The source is only read. The target is written in one go: PostgreSQL in
// one transaction (an error leaves it unchanged), D1 in batches. The target must not hold store data yet
// (products, customers, users or orders), unless --replace is given for PostgreSQL. For D1, move
// .wrangler/state/v3/d1 aside instead; `npm run dev:worker` then creates an empty one.
//
// The databases do not sync by themselves: copy before switching DB_ENGINE, or the other side's changes are
// not there.
import pg from "pg";
import { describeD1, openD1, targetFromArgs } from "./lib/d1.mjs";
import { clientOptions, databaseUrl, describeTarget, maskSecrets, PG_SCHEMA } from "./lib/pg-env.mjs";

const argv = process.argv.slice(2);
const to = argv.includes("--to") ? argv[argv.indexOf("--to") + 1] : undefined;
const DRY = argv.includes("--dry-run");
const REPLACE = argv.includes("--replace");
if (to !== "postgres" && to !== "d1") {
  console.error("Usage: npm run db:copy -- --to postgres|d1 [--dry-run] [--replace] [--persist-to <dir>]");
  process.exit(2);
}
if (REPLACE && to === "d1") {
  console.error("--replace is for PostgreSQL only. For D1, move .wrangler/state/v3/d1 aside, run `npm run db:migrate`, then copy.");
  process.exit(2);
}
const d1Target = targetFromArgs(argv);
if (d1Target.remote) {
  console.error("Only the local D1 is supported here.");
  process.exit(2);
}
const url = databaseUrl();
const log = (...a) => console.log("[copy-db]", ...a);
const SKIP = new Set(["d1_migrations", "sqlite_sequence", "_cf_KV", "_cf_METADATA", "schema_migrations"]);
/** Tables that show whether a database already holds a store. */
const STORE_TABLES = ["products", "customers", "users", "orders"];
/** Bytes of SQL per PostgreSQL statement, rows per D1 batch. */
const PG_CHUNK = 1_000_000;
const D1_CHUNK = 200;

// node-postgres → the values D1 holds: whole numbers as numbers, JSON and dates as their text, flags as 1/0.
const PARSERS = {
  16: (v) => (v === "t" ? 1 : 0),
  20: (v) => {
    const n = Number(v);
    if (!Number.isSafeInteger(n)) throw new Error(`BIGINT value out of range: ${v}`);
    return n;
  },
  1700: Number,
  114: String,
  3802: String,
  1082: String,
  1114: String,
  1184: String,
};
const types = { getTypeParser: (oid, format) => PARSERS[oid] ?? pg.types.getTypeParser(oid, format) };

/** A value as a PostgreSQL literal of unknown type (the column gives it its type). */
function pgLiteral(v) {
  if (v === null || v === undefined) return "NULL";
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return `decode('${Buffer.from(v instanceof ArrayBuffer ? v : v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)).toString("hex")}', 'hex')`;
  if (typeof v === "number" && !Number.isFinite(v)) return "NULL";
  const s = String(v);
  if (s.includes("\u0000")) throw new Error("Text values cannot contain NUL characters");
  return s.includes("\\") ? `E'${s.replace(/\\/g, "\\\\").replace(/'/g, "''")}'` : `'${s.replace(/'/g, "''")}'`;
}

/** A value as an SQLite literal: integers stay integers (D1 would bind JS numbers as REAL). */
function sqliteLiteral(v) {
  if (v === null || v === undefined) return "NULL";
  if (Buffer.isBuffer(v)) return `X'${v.toString("hex")}'`;
  if (typeof v === "number") return !Number.isFinite(v) ? "NULL" : v < 0 ? `(${v})` : String(v);
  const s = String(v);
  if (s.includes("\u0000")) throw new Error("Text values cannot contain NUL characters");
  return `'${s.replace(/'/g, "''")}'`;
}

/** Rows of a self-referencing table ordered so a row comes after the row it points at. */
function parentsFirst(rows, col) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const depth = (r, seen = new Set()) => (r[col] == null || !byId.has(r[col]) || seen.has(r.id) ? 0 : (seen.add(r.id), 1 + depth(byId.get(r[col]), seen)));
  return [...rows].sort((a, b) => depth(a) - depth(b) || a.id - b.id);
}

async function d1Schema(d1) {
  const tables = (await d1.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%_fts%' ORDER BY name")).map((r) => r.name).filter((t) => !SKIP.has(t));
  const out = {};
  for (const t of tables) {
    const info = await d1.all(`PRAGMA table_info("${t}")`);
    out[t] = {
      cols: info.map((r) => r.name),
      pk: info.filter((r) => r.pk > 0).sort((a, b) => a.pk - b.pk).map((r) => r.name),
      fks: (await d1.all(`PRAGMA foreign_key_list("${t}")`)).map((r) => ({ table: r.table, from: r.from })),
    };
  }
  return out;
}

async function pgSchema(client) {
  const rows = (await client.query(
    `SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
     WHERE c.table_schema = $1 AND tb.table_type = 'BASE TABLE' AND c.is_generated = 'NEVER' ORDER BY c.table_name, c.ordinal_position`,
    [PG_SCHEMA],
  )).rows;
  const out = {};
  for (const r of rows) if (!SKIP.has(r.t)) (out[r.t] ??= { cols: [] }).cols.push(r.c);
  return out;
}

/** Parents before children, from D1's foreign keys (the same in both schemas). */
function insertOrder(schema) {
  const order = [];
  const visit = (t, path = new Set()) => {
    if (order.includes(t) || path.has(t) || !schema[t]) return;
    path.add(t);
    for (const fk of schema[t].fks) if (fk.table !== t) visit(fk.table, path);
    order.push(t);
  };
  Object.keys(schema).forEach((t) => visit(t));
  return order;
}

async function main() {
  log(`${to === "postgres" ? "from" : "to"} ${describeD1(d1Target)}; ${to === "postgres" ? "to" : "from"} ${describeTarget(url)}, schema ${PG_SCHEMA}${DRY ? " (dry run)" : ""}`);
  const d1 = await openD1(d1Target);
  const client = new pg.Client({ ...clientOptions(url), application_name: "petstore-copy-db", types });
  try {
    await client.connect();
    if (!(await client.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [PG_SCHEMA])).rowCount) throw new Error(`PostgreSQL has no schema ${PG_SCHEMA} yet: run \`npm run db:migrate:pg\` first.`);
    await client.query(`SET search_path TO ${PG_SCHEMA}, public`);
    const ds = await d1Schema(d1);
    if (!Object.keys(ds).length) throw new Error("The local D1 has no tables: run `npm run db:migrate` first.");
    const ps = await pgSchema(client);
    const tables = insertOrder(ds).filter((t) => ps[t]);
    const onlyD1 = Object.keys(ds).filter((t) => !ps[t]);
    const onlyPg = Object.keys(ps).filter((t) => !ds[t]);
    if (onlyD1.length || onlyPg.length) log(`tables on one side only (not copied): ${[...onlyD1.map((t) => `${t} (D1)`), ...onlyPg.map((t) => `${t} (PostgreSQL)`)].join(", ")}`);
    const cols = Object.fromEntries(tables.map((t) => [t, ds[t].cols.filter((c) => ps[t].cols.includes(c))]));
    for (const t of tables) {
      const diff = [...ds[t].cols.filter((c) => !ps[t].cols.includes(c)).map((c) => `${c} (D1)`), ...ps[t].cols.filter((c) => !ds[t].cols.includes(c)).map((c) => `${c} (PostgreSQL)`)];
      if (diff.length) log(`note: ${t} columns on one side only (not copied): ${diff.join(", ")}`);
    }

    // Read the source.
    const data = {};
    if (to === "postgres") {
      for (const t of tables) {
        const order = ds[t].pk.length ? ds[t].pk.map((c) => `"${c}"`).join(", ") : "rowid";
        const rows = [];
        for (let off = 0; ; off += 1000) {
          const page = await d1.all(`SELECT ${cols[t].map((c) => `"${c}"`).join(", ")} FROM "${t}" ORDER BY ${order} LIMIT 1000 OFFSET ${off}`);
          rows.push(...page);
          if (page.length < 1000) break;
        }
        data[t] = rows;
      }
    } else {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      for (const t of tables) {
        const order = ds[t].pk.length ? `ORDER BY ${ds[t].pk.map((c) => `"${c}"`).join(", ")}` : "";
        data[t] = (await client.query(`SELECT ${cols[t].map((c) => `"${c}"`).join(", ")} FROM "${t}" ${order}`)).rows;
      }
      await client.query("ROLLBACK");
    }
    const total = Object.values(data).reduce((n, r) => n + r.length, 0);
    log(`read ${total} rows: ${tables.filter((t) => data[t].length).map((t) => `${t} ${data[t].length}`).join(", ")}`);

    // Is the target empty?
    const targetCounts = {};
    for (const t of tables) {
      targetCounts[t] = to === "postgres" ? (await client.query(`SELECT COUNT(*) AS n FROM "${t}"`)).rows[0].n : (await d1.all(`SELECT COUNT(*) AS n FROM "${t}"`))[0].n;
    }
    const held = STORE_TABLES.filter((t) => targetCounts[t] > 0);
    if (held.length && !REPLACE) {
      throw new Error(`The target already holds store data (${held.map((t) => `${t} ${targetCounts[t]}`).join(", ")}). ${to === "postgres" ? "Add --replace to empty its tables first." : "Move .wrangler/state/v3/d1 aside, run `npm run db:migrate`, then copy again."}`);
    }
    if (DRY) {
      log(`would write ${total} rows in this order: ${tables.filter((t) => data[t].length).join(" → ")}`);
      log("dry run: nothing written");
      return;
    }

    const t0 = Date.now();
    if (to === "postgres") {
      // One transaction: either everything is copied or nothing changes.
      await client.query("BEGIN");
      try {
        if (REPLACE) {
          // TRUNCATE does not run the append-only row triggers; the copy brings those rows back.
          await client.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
        } else {
          // Reference rows the migrations put in are replaced by the copied ones.
          for (const t of [...tables].reverse()) if (data[t].length && targetCounts[t] > 0) await client.query(`DELETE FROM "${t}"`);
        }
        for (const t of tables) {
          let rows = data[t];
          if (!rows.length) continue;
          const self = ds[t].fks.find((fk) => fk.table === t);
          if (self) rows = parentsFirst(rows, self.from);
          const head = `INSERT INTO "${t}" (${cols[t].map((c) => `"${c}"`).join(", ")}) VALUES\n`;
          let values = [];
          let size = 0;
          const flush = async () => {
            if (!values.length) return;
            await client.query(head + values.join(",\n"));
            values = [];
            size = 0;
          };
          for (const r of rows) {
            const v = `(${cols[t].map((c) => pgLiteral(r[c])).join(", ")})`;
            if (size + v.length > PG_CHUNK) await flush();
            values.push(v);
            size += v.length;
          }
          await flush();
          process.stdout.write(`  ${t} ${rows.length}\n`);
        }
        // Explicit ids leave the identity sequences behind: the next new row continues after the largest id.
        const identity = (await client.query("SELECT table_name AS t FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'id' AND is_identity = 'YES'", [PG_SCHEMA])).rows.map((r) => r.t);
        if (identity.length) {
          await client.query(identity.map((t) => `SELECT setval(pg_get_serial_sequence('"${t}"', 'id'), COALESCE((SELECT MAX(id) FROM "${t}"), 1), (SELECT MAX(id) FROM "${t}") IS NOT NULL)`).join(";\n"));
        }
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      }
    } else {
      for (const t of [...tables].reverse()) if (data[t].length && targetCounts[t] > 0) await d1.batch([[`DELETE FROM "${t}"`]]);
      for (const t of tables) {
        let rows = data[t];
        if (!rows.length) continue;
        const self = ds[t].fks.find((fk) => fk.table === t);
        if (self) rows = parentsFirst(rows, self.from);
        const head = `INSERT INTO "${t}" (${cols[t].map((c) => `"${c}"`).join(", ")}) VALUES `;
        for (let i = 0; i < rows.length; i += D1_CHUNK) {
          await d1.batch(rows.slice(i, i + D1_CHUNK).map((r) => [head + `(${cols[t].map((c) => sqliteLiteral(r[c])).join(", ")})`]));
        }
        process.stdout.write(`  ${t} ${rows.length}\n`);
      }
    }
    log(`copied ${total} rows in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    log(`to run the Worker on it: DB_ENGINE=${to} in .dev.vars, then restart \`npm run dev:worker\``);
  } finally {
    await client.end().catch(() => {});
    await d1.close();
  }
}

main().catch((e) => {
  console.error("Copy failed:", maskSecrets(e.message ?? e, url));
  process.exitCode = 1;
});
