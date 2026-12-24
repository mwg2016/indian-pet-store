// The services on PostgreSQL (DB_ENGINE=postgres), in PGlite: a real PostgreSQL compiled to WebAssembly, in memory
// in this process. migrations-pg/ is applied to a fresh schema `shop`, so nothing touches the Aiven database.
// The tests themselves are in services.suite.ts.
//   npm run test:pg   (a few seconds)      npm run test:db   (D1 and PostgreSQL)
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { afterAll, beforeAll, describe } from "vitest";
import { PG_PARSERS, PgDb } from "../../src/worker/lib/db";
import { integrationEnabled, ownerCtx, serviceSuite, testEnv } from "./services.suite";

const ROOT = resolve(__dirname, "../..");

/** A PGlite database with migrations-pg applied in schema `shop`, behind the Worker's PgDb. */
export async function pgliteDb() {
  const pglite = new PGlite({ extensions: { citext } });
  await pglite.exec("CREATE SCHEMA shop; SET search_path TO shop, public;");
  const dir = join(ROOT, "migrations-pg");
  for (const f of readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort()) await pglite.exec(readFileSync(join(dir, f), "utf8"));
  const db = new PgDb(async () => ({
    async query(sql: string) {
      const rs = await pglite.exec(sql, { parsers: PG_PARSERS as any });
      return rs.map((r) => ({ rows: r.rows as Record<string, unknown>[], changes: r.affectedRows ?? 0 }));
    },
    close: async () => {},
  }), "pglite");
  return { db, close: () => pglite.close() };
}

describe.skipIf(!integrationEnabled || process.env.npm_lifecycle_event === "test:d1")("PostgreSQL", () => {
  serviceSuite("services on PostgreSQL (PGlite)", async () => {
    const { db, close } = await pgliteDb();
    const env = testEnv(db, { DB_ENGINE: "postgres" });
    return { ctx: await ownerCtx(env), dispose: close };
  }, { beforeAll, afterAll });
});
