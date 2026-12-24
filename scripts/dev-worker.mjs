#!/usr/bin/env node
// `npm run dev:worker` — runs `wrangler dev` on the database DB_ENGINE names (.dev.vars or the environment):
//   DB_ENGINE=d1 (default)   the local D1 database (.wrangler/state). Pending migrations/*.sql are applied first,
//                            so a fresh checkout gets an empty store with the schema in place.
//   DB_ENGINE=postgres       PostgreSQL at DATABASE_URL (schema `shop`), through the HYPERDRIVE binding:
//                            workerd cannot check Aiven's own certificate authority, so wrangler (Node) makes the
//                            TLS connection and the Worker talks to it locally. Apply migrations-pg/ with
//                            `npm run db:migrate:pg`.
// See docs/DATABASE_SWITCH.md.
//
// Extra arguments are passed to wrangler, e.g. `npm run dev:worker -- --port 8788 --inspector-port 9239`.
// A --persist-to <dir> argument is used for the D1 migrations too (a separate test database).
import { spawn } from "node:child_process";
import { join } from "node:path";
import { ROOT, wrangler } from "./lib/d1.mjs";
import { readVarsFile } from "./lib/pg-env.mjs";

const args = process.argv.slice(2);
const vars = readVarsFile(join(ROOT, ".dev.vars"));
const varArg = args.findIndex((a, i) => args[i - 1] === "--var" && a.startsWith("DB_ENGINE:"));
const raw = (varArg >= 0 ? args[varArg].slice("DB_ENGINE:".length) : process.env.DB_ENGINE || vars.DB_ENGINE || "").trim().toLowerCase();
const engine = !raw || ["d1", "sqlite", "cloudflare"].includes(raw) ? "d1" : ["postgres", "pg", "postgresql", "aiven"].includes(raw) ? "postgres" : null;
if (!engine) {
  console.error(`DB_ENGINE must be "d1" or "postgres", not "${raw}".`);
  process.exit(2);
}
const env = { ...process.env };
const extra = varArg >= 0 ? [] : ["--var", `DB_ENGINE:${engine}`];

if (engine === "postgres") {
  const url = process.env.DATABASE_URL || vars.DATABASE_URL;
  if (!url) {
    console.error("DB_ENGINE=postgres needs DATABASE_URL in .dev.vars.");
    process.exit(2);
  }
  // wrangler's local Hyperdrive reads the origin from this variable (never printed).
  env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ||= url;
  console.log("[dev-worker] database: PostgreSQL (DATABASE_URL, schema shop) through the local HYPERDRIVE binding");
} else {
  const persist = args.includes("--persist-to") ? ["--persist-to", args[args.indexOf("--persist-to") + 1]] : [];
  wrangler("d1", "migrations", "apply", "pet-care", "--local", ...persist);
  console.log("[dev-worker] database: local D1 (.wrangler/state)");
}

const bin = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const child = spawn(process.execPath, [bin, "dev", ...extra, ...args], { cwd: ROOT, stdio: "inherit", env });
const forward = (sig) => () => child.kill(sig);
process.on("SIGINT", forward("SIGINT"));
process.on("SIGTERM", forward("SIGTERM"));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
