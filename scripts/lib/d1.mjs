// Opens the store's D1 database from a Node script.
//   local (default): the database `wrangler dev` uses (.wrangler/state, or --persist-to <dir>), through the
//                    same binding the Worker gets (wrangler getPlatformProxy).
//   --remote:        the Cloudflare database (needs `npx wrangler login`); add --env production|staging for
//                    those environments. Statements go through `wrangler d1 execute --remote --file`.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const require = createRequire(join(ROOT, "package.json"));
const WRANGLER = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");

/** --remote / --env <name> / --persist-to <dir> from argv. */
export function targetFromArgs(argv = process.argv.slice(2)) {
  const val = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  return { remote: argv.includes("--remote"), env: val("--env"), persistTo: val("--persist-to") };
}

export function describeD1(t) {
  return t.remote ? `Cloudflare D1 (remote${t.env ? `, env ${t.env}` : ""})` : `local D1 (${t.persistTo ?? ".wrangler/state"})`;
}

/** One value as an SQLite literal. */
export function sqlLiteral(v) {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "NULL";
    return v < 0 ? `(${v})` : String(v);
  }
  const s = String(v);
  if (s.includes("\u0000")) throw new Error("Text values cannot contain NUL characters");
  return `'${s.replace(/'/g, "''")}'`;
}

/** Replaces each `?` (outside quotes) with its value as a literal. */
export function inline(sql, params = []) {
  let i = 0;
  let out = "";
  for (let k = 0; k < sql.length; k++) {
    const ch = sql[k];
    if (ch === "'") {
      const end = sql.indexOf("'", k + 1);
      out += sql.slice(k, end + 1);
      k = end;
    } else if (ch === "?") {
      if (i >= params.length) throw new Error("Not enough values for the statement");
      out += sqlLiteral(params[i++]);
    } else out += ch;
  }
  if (i !== params.length) throw new Error("Too many values for the statement");
  return out;
}

/**
 * { all(sql, ...params) → rows, batch([[sql, ...params], …]) → one result per statement (atomic), close() }.
 * Values are written into the SQL as literals (D1 would bind JS numbers as REAL).
 */
export async function openD1(t) {
  if (t.remote) {
    const run = (sqlText) => {
      const dir = mkdtempSync(join(tmpdir(), "petstore-d1-"));
      const file = join(dir, "statements.sql");
      try {
        writeFileSync(file, sqlText);
        const out = execFileSync(process.execPath, [WRANGLER, "d1", "execute", "pet-care", "--remote", "--json", "--file", file, ...(t.env ? ["--env", t.env] : [])], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
        return JSON.parse(out);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    return {
      async all(sql, ...params) {
        return run(inline(sql, params) + ";")[0]?.results ?? [];
      },
      async batch(list) {
        return run(list.map(([sql, ...params]) => inline(sql, params) + ";").join("\n")).map((r) => ({ results: r.results ?? [], changes: r.meta?.changes ?? 0 }));
      },
      async close() {},
    };
  }
  const { getPlatformProxy } = require("wrangler");
  // wrangler's --persist-to <dir> keeps its files in <dir>/v3, the folder getPlatformProxy wants.
  const { env, dispose } = await getPlatformProxy({ configPath: join(ROOT, "wrangler.jsonc"), ...(t.persistTo ? { persist: { path: join(t.persistTo, "v3") } } : {}) });
  const d1 = env.D1;
  return {
    async all(sql, ...params) {
      return (await d1.prepare(inline(sql, params)).all()).results;
    },
    async batch(list) {
      const res = await d1.batch(list.map(([sql, ...params]) => d1.prepare(inline(sql, params))));
      return res.map((r) => ({ results: r.results ?? [], changes: r.meta?.changes ?? 0 }));
    },
    close: () => dispose(),
  };
}

/** Runs wrangler with the given arguments in the project folder (output shown). */
export function wrangler(...args) {
  execFileSync(process.execPath, [WRANGLER, ...args], { cwd: ROOT, stdio: "inherit" });
}
