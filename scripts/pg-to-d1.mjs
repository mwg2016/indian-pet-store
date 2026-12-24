#!/usr/bin/env node
// One-time copy of the store's data from PostgreSQL (DATABASE_URL in .dev.vars) into the LOCAL D1 database
// (.wrangler/state, the one `npm run dev:worker` uses). PostgreSQL is only read (one read-only transaction).
//
//   node scripts/pg-to-d1.mjs --dry-run   read and transform everything, print the plan, copy nothing
//                                         (it does apply pending migrations to the local D1)
//   node scripts/pg-to-d1.mjs             apply migrations to local D1 if needed, then copy (refuses if D1 has data)
//   … --persist-to <dir>                  use another local state folder instead of .wrangler/state (a test copy)
//
// What changes on the way:
//   • Sizes (variants) and photos get product-scoped ids: product_id * 1000 + n, n = 1, 2, … in their
//     display order. Every variant_id column (stock batches and movements, reminder rules, reminders,
//     order lines) is rewritten with the same map.
//   • customers.tags / group_ids (PostgreSQL arrays) become JSON arrays; jsonb columns become JSON text.
//   • products.sold_qty (new) is the units on orders whose stock was committed and not restocked.
// Old audit-log entries keep the variant ids they were written with (the log is append-only).
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import pg from "pg";
import { clientOptions, databaseUrl, describeTarget, maskSecrets, ROOT } from "./lib/pg-env.mjs";

const require = createRequire(join(ROOT, "package.json"));
const DRY = process.argv.includes("--dry-run");
const persistIdx = process.argv.indexOf("--persist-to");
const PERSIST = persistIdx > 0 ? process.argv[persistIdx + 1] : undefined;
const ID_SPAN = 1000;
const SKIP_TABLES = new Set(["schema_migrations", "d1_migrations", "sqlite_sequence", "_cf_KV", "_cf_METADATA"]);
/** Columns holding a variant id (products.variants[].id). */
const VARIANT_REFS = { inventory_batches: ["variant_id"], inventory_movements: ["variant_id"], reminder_rules: ["variant_id"], reminders: ["variant_id"], order_items: ["variant_id"] };
/** Rows per D1 batch (one statement per row). */
const CHUNK = 200;

pg.types.setTypeParser(20, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`BIGINT value out of range: ${v}`);
  return n;
});

const url = databaseUrl();
const log = (...a) => console.log("[pg-to-d1]", ...a);

// ── Read PostgreSQL ──
async function readPostgres() {
  const client = new pg.Client({ ...clientOptions(url), application_name: "petstore-pg-to-d1" });
  await client.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const tables = (await client.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1")).rows.map((r) => r.table_name);
    const data = {};
    for (const t of tables) {
      if (SKIP_TABLES.has(t)) continue;
      const order = (await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'id'", [t])).rowCount ? "ORDER BY id" : "";
      data[t] = (await client.query(`SELECT * FROM public."${t}" ${order}`)).rows;
    }
    await client.query("ROLLBACK");
    return data;
  } finally {
    await client.end();
  }
}

// ── Transform ──
function remapProducts(data) {
  const variantMap = new Map();
  const imageMap = new Map();
  const byOrder = (a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id;
  for (const p of data.products) {
    const variants = [...(p.variants ?? [])].sort(byOrder);
    const images = [...(p.images ?? [])].sort(byOrder);
    if (variants.length >= ID_SPAN || images.length >= ID_SPAN) throw new Error(`Product ${p.id} has ${variants.length} sizes / ${images.length} photos; at most ${ID_SPAN - 1} fit`);
    p.variants = variants.map((v, i) => {
      const id = p.id * ID_SPAN + i + 1;
      variantMap.set(Number(v.id), id);
      return { ...v, id };
    });
    p.images = images.map((im, i) => {
      const id = p.id * ID_SPAN + i + 1;
      imageMap.set(Number(im.id), id);
      return { ...im, id };
    });
  }
  for (const [table, cols] of Object.entries(VARIANT_REFS)) {
    for (const row of data[table] ?? []) {
      for (const c of cols) {
        if (row[c] == null) continue;
        const to = variantMap.get(Number(row[c]));
        if (to === undefined) throw new Error(`${table}.${c} = ${row[c]} points at a size that no product has`);
        row[c] = to;
      }
    }
  }
  // Units sold: order lines whose stock left the shelf for good.
  const committed = new Set((data.orders ?? []).filter((o) => o.stock_state === "committed").map((o) => o.id));
  const sold = new Map();
  for (const it of data.order_items ?? []) if (committed.has(it.order_id)) sold.set(it.product_id, (sold.get(it.product_id) ?? 0) + it.quantity);
  for (const p of data.products) p.sold_qty = sold.get(p.id) ?? 0;
  return { variants: variantMap.size, images: imageMap.size };
}

/** A PostgreSQL value as a D1 value: JSON for objects/arrays, ArrayBuffer for bytea. */
function toD1(v) {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "object") return JSON.stringify(v);
  return v;
}

/** INSERT with whole numbers and NULLs written in (D1 binds JS numbers as REAL) and the rest bound. */
function insertSql(table, cols, row) {
  const params = [];
  const vals = cols.map((c) => {
    const v = toD1(row[c]);
    if (v === null) return "NULL";
    if (typeof v === "number" && Number.isSafeInteger(v)) return v < 0 ? `(${v})` : String(v);
    params.push(v);
    return `?${params.length}`;
  });
  return { sql: `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${vals.join(", ")})`, params };
}

/** Rows of a self-referencing table ordered so a row comes after the row it points at. */
function parentsFirst(rows, col) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const depth = (r, seen = new Set()) => (r[col] == null || !byId.has(r[col]) || seen.has(r.id) ? 0 : (seen.add(r.id), 1 + depth(byId.get(r[col]), seen)));
  return [...rows].sort((a, b) => depth(a) - depth(b) || a.id - b.id);
}

// ── D1 ──
function wrangler(...args) {
  const bin = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
  execFileSync(process.execPath, [bin, ...args], { cwd: ROOT, stdio: "inherit" });
}

async function main() {
  log(`source: ${describeTarget(url)} (read only)`);
  const data = await readPostgres();
  const counts = Object.fromEntries(Object.entries(data).map(([t, rows]) => [t, rows.length]));
  const remapped = remapProducts(data);
  log(`read ${Object.keys(data).length} tables, ${Object.values(counts).reduce((a, b) => a + b, 0)} rows; new ids for ${remapped.variants} sizes and ${remapped.images} photos`);

  if (PERSIST) log(`local D1 state: ${PERSIST}`);
  wrangler("d1", "migrations", "apply", "pet-care", "--local", ...(PERSIST ? ["--persist-to", PERSIST] : []));
  const { getPlatformProxy } = require("wrangler");
  // wrangler's --persist-to <dir> keeps its files in <dir>/v3, which is the folder getPlatformProxy wants.
  const { env, dispose } = await getPlatformProxy({ configPath: join(ROOT, "wrangler.jsonc"), ...(PERSIST ? { persist: { path: join(PERSIST, "v3") } } : {}) });
  const d1 = env.D1;
  try {
    const d1Tables = (await d1.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()).results.map((r) => r.name).filter((t) => !SKIP_TABLES.has(t));
    if (!d1Tables.length) throw new Error("Local D1 has no tables. Run without --dry-run (applies migrations) or `npx wrangler d1 migrations apply pet-care --local`.");
    const cols = {};
    const fks = {};
    for (const t of d1Tables) {
      cols[t] = (await d1.prepare(`PRAGMA table_info("${t}")`).all()).results.map((r) => r.name);
      fks[t] = (await d1.prepare(`PRAGMA foreign_key_list("${t}")`).all()).results.map((r) => ({ table: r.table, from: r.from }));
    }
    const missing = Object.keys(data).filter((t) => !cols[t]);
    if (missing.length) throw new Error(`PostgreSQL tables with no D1 table: ${missing.join(", ")}`);
    const empty = d1Tables.filter((t) => !data[t]);
    if (empty.length) log(`D1 tables with no PostgreSQL data (left empty): ${empty.join(", ")}`);
    for (const t of Object.keys(data)) {
      const dropped = Object.keys(data[t][0] ?? {}).filter((c) => !cols[t].includes(c));
      if (dropped.length) log(`note: ${t} columns not in D1 (not copied): ${dropped.join(", ")}`);
    }

    // Parents before children.
    const order = [];
    const visit = (t, path = new Set()) => {
      if (order.includes(t) || path.has(t)) return;
      path.add(t);
      for (const fk of fks[t]) if (fk.table !== t && cols[fk.table]) visit(fk.table, path);
      order.push(t);
    };
    d1Tables.forEach((t) => visit(t));

    if (DRY) {
      const p = data.products.find((x) => x.variants.length > 1) ?? data.products[0];
      log("sample product", p.id, "sizes", p.variants.map((v) => `${v.id}:${v.sku}`).join(", "), "photos", p.images.map((i) => i.id).join(", "));
      log("insert order:", order.filter((t) => data[t]?.length).map((t) => `${t}(${data[t].length})`).join(" → "));
      log("dry run: nothing written");
      return;
    }

    const existing = (await d1.prepare("SELECT (SELECT COUNT(*) FROM products) + (SELECT COUNT(*) FROM customers) + (SELECT COUNT(*) FROM users) AS n").first()).n;
    if (existing > 0) throw new Error("Local D1 already holds products, customers or users. Move .wrangler/state/v3/d1 aside to start over.");

    // Reference rows the migration put in are replaced by the copied ones.
    for (const t of [...order].reverse()) if (data[t]?.length) await d1.prepare(`DELETE FROM "${t}"`).run();

    for (const t of order) {
      let rows = data[t];
      if (!rows?.length) continue;
      const selfFk = fks[t].find((fk) => fk.table === t);
      if (selfFk) rows = parentsFirst(rows, selfFk.from);
      const use = cols[t].filter((c) => c in rows[0] || (t === "products" && c === "sold_qty"));
      for (let i = 0; i < rows.length; i += CHUNK) {
        const stmts = rows.slice(i, i + CHUNK).map((r) => {
          const q = insertSql(t, use, r);
          return d1.prepare(q.sql).bind(...q.params);
        });
        await d1.batch(stmts);
      }
      const n = (await d1.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).first()).n;
      if (n !== rows.length) throw new Error(`${t}: copied ${rows.length} rows but D1 has ${n}`);
      log(`${t}: ${n}`);
    }

    // Run the size/photo rules the insert trigger skips for copied rows (the update triggers check them),
    // and recompute the listing columns.
    for (let id = 0, max = (await d1.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM products").first()).m; id <= max; id += 500) {
      await d1.prepare("UPDATE products SET variants = variants, images = images WHERE id > ? AND id <= ?").bind(id, id + 500).run();
    }
    const dupSku = await d1.prepare("SELECT lower(trim(json_extract(e.value, '$.sku'))) AS sku, COUNT(*) AS n FROM products p, json_each(p.variants) e GROUP BY 1 HAVING n > 1 LIMIT 5").all();
    if (dupSku.results.length) throw new Error(`Duplicate SKUs: ${JSON.stringify(dupSku.results)}`);
    const fkErrors = await d1.prepare("PRAGMA foreign_key_check").all();
    if (fkErrors.results.length) throw new Error(`Foreign key problems: ${JSON.stringify(fkErrors.results.slice(0, 5))}`);
    const size = await d1.prepare("SELECT COUNT(*) AS n FROM product_variants").run();
    log(`checks passed; ${(size.meta.size_after / 1e6).toFixed(1)} MB in local D1`);
  } finally {
    await dispose();
  }
}

main().catch((e) => {
  console.error("[pg-to-d1] failed:", maskSecrets(String(e?.stack ?? e?.message ?? e), url));
  process.exitCode = 1;
});
