import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileSql, compilePg, engineOf, IDENTITY_ID_TABLES, inlineParams, MAX_BOUND_PARAMS, pgLiteral, sqlLiteral, toD1Value } from "../../src/worker/lib/db";
import { mapDbError } from "../../src/worker/lib/errors";

describe("toD1Value", () => {
  it("converts JS values to what D1 accepts", () => {
    expect(toD1Value(undefined)).toBeNull();
    expect(toD1Value(Number.NaN)).toBeNull();
    expect(toD1Value(true)).toBe(1);
    expect(toD1Value(10n)).toBe(10);
    expect(toD1Value(2n ** 60n)).toBe("1152921504606846976");
    expect(toD1Value(new Date("2026-12-22T10:00:00.000Z"))).toBe("2026-12-22T10:00:00.000Z");
    const buf = toD1Value(new Uint8Array([9, 1, 2, 3]).subarray(1)) as ArrayBuffer;
    expect([...new Uint8Array(buf)]).toEqual([1, 2, 3]);
  });
  it("rejects objects and arrays", () => {
    expect(() => toD1Value({})).toThrow(TypeError);
    expect(() => toD1Value([1])).toThrow(TypeError);
  });
});

describe("sqlLiteral", () => {
  it("writes SQLite literals", () => {
    expect(sqlLiteral("abc")).toBe("'abc'");
    expect(sqlLiteral(42)).toBe("42");
    expect(sqlLiteral(-7)).toBe("(-7)");
    expect(sqlLiteral(1.5)).toBe("1.5");
    expect(sqlLiteral(false)).toBe("0");
    expect(sqlLiteral(null)).toBe("NULL");
    expect(sqlLiteral(new Uint8Array([0, 255]))).toBe("X'00ff'");
  });
  it("doubles quotes and leaves backslashes alone (SQLite strings have no escapes)", () => {
    expect(sqlLiteral("it's")).toBe("'it''s'");
    expect(sqlLiteral("a\\b")).toBe("'a\\b'");
    expect(sqlLiteral("'; DROP TABLE x; --")).toBe("'''; DROP TABLE x; --'");
  });
  it("rejects NUL characters", () => {
    expect(() => sqlLiteral("a\u0000b")).toThrow(/NUL/);
  });
});

describe("inlineParams", () => {
  it("replaces ? in order and ?NNN by number; bare ? continues after the largest index", () => {
    expect(inlineParams("SELECT * FROM t WHERE a = ? AND b = ?", [1, "x"])).toBe("SELECT * FROM t WHERE a = 1 AND b = 'x'");
    expect(inlineParams("SELECT ?2, ?1, ?", ["a", "b", "c"])).toBe("SELECT 'b', 'a', 'c'");
  });
  it("leaves ? alone inside strings, identifiers and comments", () => {
    const sql = "SELECT '?', 'it''s ?', \"we?ird\", [br?ckets], `ba?k` -- ? comment\n, /* ? */ ?";
    expect(inlineParams(sql, [7])).toBe("SELECT '?', 'it''s ?', \"we?ird\", [br?ckets], `ba?k` -- ? comment\n, /* ? */ 7");
  });
  it("does not re-scan inlined values", () => {
    expect(inlineParams("SELECT ?, ?", ["?", "?1"])).toBe("SELECT '?', '?1'");
  });
  it("fails on a missing or extra binding, like D1", () => {
    expect(() => inlineParams("SELECT ?, ?", [1])).toThrow(/Wrong number/);
    expect(() => inlineParams("SELECT 1", [1])).toThrow(/Wrong number/);
  });
});

describe("compileSql", () => {
  it("writes whole numbers and NULLs in (D1 would bind numbers as REAL) and binds the rest, renumbered", () => {
    expect(compileSql("UPDATE t SET a = ?, b = ?, c = ?, d = ? WHERE id = ?", ["x", 5, null, 2.5, 9])).toEqual({
      sql: "UPDATE t SET a = ?1, b = 5, c = NULL, d = ?2 WHERE id = 9",
      params: ["x", 2.5],
    });
  });
  it("binds a reused ?N once", () => {
    expect(compileSql("SELECT ?1, ?2, ?1, ?3", ["a", 4, "b"])).toEqual({ sql: "SELECT ?1, 4, ?1, ?2", params: ["a", "b"] });
  });
  it("puts a negative number in brackets so `x-?` cannot become a comment", () => {
    expect(compileSql("SELECT 1-?", [-1]).sql).toBe("SELECT 1-(-1)");
  });
  it("writes every value in when more than D1's limit would stay bound", () => {
    const many = Array.from({ length: MAX_BOUND_PARAMS + 1 }, (_, i) => `v${i}`);
    const out = compileSql(`SELECT ${many.map(() => "?").join(",")}`, many);
    expect(out.params).toEqual([]);
    expect(out.sql).toBe(`SELECT ${many.map((v) => `'${v}'`).join(",")}`);
  });
});

describe("mapDbError (D1)", () => {
  const d1 = (msg: string) => new Error(`D1_ERROR: ${msg}: SQLITE_CONSTRAINT`);
  it("maps the stock CHECK constraints to OUT_OF_STOCK", () => {
    expect((mapDbError(d1("CHECK constraint failed: variants_reserved_le_on_hand")) as any).code).toBe("OUT_OF_STOCK");
    expect((mapDbError(d1("CHECK constraint failed: variants_on_hand_nonneg")) as any).code).toBe("OUT_OF_STOCK");
  });
  it("maps coupon limit, order version and other unique/check failures", () => {
    expect((mapDbError(d1("CHECK constraint failed: discount_codes_usage_limit")) as any).message).toMatch(/usage limit/);
    expect((mapDbError(d1("UNIQUE constraint failed: order_events.order_id, order_events.seq")) as any).message).toMatch(/changed by someone else/);
    const dup = mapDbError(d1("UNIQUE constraint failed: categories.slug")) as any;
    expect(dup.code).toBe("CONFLICT");
    expect(dup.message).toBe("Duplicate value (categories.slug)");
    expect((mapDbError(d1("CHECK constraint failed: customers_json_shape")) as any).code).toBe("VALIDATION_ERROR");
  });
  it("passes other database errors through", () => {
    const e = new Error("D1_ERROR: no such table: nope: SQLITE_ERROR");
    expect(mapDbError(e)).toBe(e);
  });
});

describe("PostgreSQL statements (DB_ENGINE=postgres)", () => {
  it("writes values as quoted literals whose type comes from the context", () => {
    expect(pgLiteral(null)).toBe("NULL");
    expect(pgLiteral(undefined)).toBe("NULL");
    expect(pgLiteral(42)).toBe("'42'");
    expect(pgLiteral(-5)).toBe("'-5'");
    expect(pgLiteral(true)).toBe("'1'");
    expect(pgLiteral("it's")).toBe("'it''s'");
    expect(pgLiteral("a\\b'c")).toBe("E'a\\\\b''c'");
    expect(pgLiteral(new Uint8Array([1, 255]))).toBe("decode('01ff', 'hex')");
    expect(() => pgLiteral({})).toThrow();
    expect(() => pgLiteral("a\u0000b")).toThrow();
  });

  it("fills ? and ?N, sends LIKE as ILIKE, and leaves quotes, comments and arrays alone", () => {
    expect(compilePg("SELECT * FROM t WHERE a = ? AND b LIKE ? ESCAPE '\\'", [1, "%x%"])).toBe("SELECT * FROM t WHERE a = '1' AND b ILIKE '%x%' ESCAPE '\\'");
    expect(compilePg("SELECT ?2, ?1, ?2", ["a", "b"])).toBe("SELECT 'b', 'a', 'b'");
    expect(compilePg("SELECT 'is it?' , x -- like ?\n, ?", [7])).toBe("SELECT 'is it?' , x -- like ?\n, '7'");
    expect(compilePg("SELECT ARRAY[?, ?]", [1, 2])).toBe("SELECT ARRAY['1', '2']");
    expect(compilePg("SELECT unlike, likely, ILIKE FROM t;  ", [])).toBe("SELECT unlike, likely, ILIKE FROM t");
    expect(() => compilePg("SELECT ?", [])).toThrow(/Wrong number/);
  });

  it("knows every table with an identity id (meta.last_row_id)", () => {
    const sql = ["0001_init.sql"].map((f) => readFileSync(resolve(__dirname, "../../migrations-pg", f), "utf8")).join("\n");
    const tables = [...sql.matchAll(/CREATE TABLE (\w+) \(\s*id BIGINT GENERATED BY DEFAULT AS IDENTITY/g)].map((m) => m[1]).sort();
    expect([...IDENTITY_ID_TABLES].sort()).toEqual(tables);
  });

  it("reads DB_ENGINE", () => {
    expect(engineOf({})).toBe("d1");
    expect(engineOf({ DB_ENGINE: " Postgres " })).toBe("postgres");
    expect(engineOf({ DB_ENGINE: "aiven" })).toBe("postgres");
    expect(engineOf({ DB_ENGINE: "d1" })).toBe("d1");
    expect(() => engineOf({ DB_ENGINE: "mysql" })).toThrow(/DB_ENGINE/);
  });
});

describe("mapDbError (PostgreSQL)", () => {
  const pgErr = (code: string, extra: Record<string, string>) => Object.assign(new Error(extra.message ?? "pg error"), { code, ...extra });
  it("maps trigger texts and constraint errors as for D1", () => {
    expect(mapDbError(pgErr("23514", { message: "CHECK constraint failed: variants_on_hand_nonneg", constraint: "variants_on_hand_nonneg" }))).toMatchObject({ code: "OUT_OF_STOCK" });
    expect(mapDbError(pgErr("23514", { message: 'new row for relation "discount_codes" violates check constraint "discount_codes_usage_limit"', constraint: "discount_codes_usage_limit" }))).toMatchObject({ code: "CONFLICT" });
    expect(mapDbError(pgErr("23505", { message: 'duplicate key value violates unique constraint "order_events_seq_key"', constraint: "order_events_seq_key" }))).toMatchObject({ code: "CONFLICT", message: expect.stringContaining("changed by someone else") });
    const dup = mapDbError(pgErr("23505", { message: 'duplicate key value violates unique constraint "users_email_key"', constraint: "users_email_key", table: "users", detail: "Key (email)=(a@b.in) already exists." })) as any;
    expect(dup).toMatchObject({ code: "CONFLICT", message: "Duplicate value (users.email)" });
    expect(mapDbError(pgErr("23514", { message: 'new row for relation "orders" violates check constraint "orders_check"', constraint: "orders_check" }))).toMatchObject({ code: "VALIDATION_ERROR" });
  });
  it("passes other database errors through", () => {
    const e = pgErr("42P01", { message: 'relation "nope" does not exist' });
    expect(mapDbError(e)).toBe(e);
  });
});
