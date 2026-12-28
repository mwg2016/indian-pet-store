#!/usr/bin/env node
// Sets a staff member's admin password from the terminal. Use it for the owner's first password (after
// that, the owner sets everyone else's in Staff users), or when the owner is locked out.
//
//   node scripts/staff-password.mjs owner@example.com
//   node scripts/staff-password.mjs owner@example.com --name "Asha Rao"   first owner of an empty store
//   … --remote [--env production]          the Cloudflare D1 database instead of the local one
//
// The password is typed twice and never shown. It works on the database `npm run dev:worker` uses: PostgreSQL
// (DATABASE_URL, schema shop; the live site uses the same one) when DB_ENGINE=postgres in the environment or
// .dev.vars, otherwise the local D1 database; --remote means the Cloudflare D1 database. It signs that person out
// everywhere, clears a lockout and writes an audit log entry. When the store has no staff at all yet, the email
// becomes the owner. All writes are one batch (one transaction on PostgreSQL).
import { describeD1, openD1, targetFromArgs } from "./lib/d1.mjs";
import { databaseUrl, dbEngine, describeTarget, maskSecrets, openPostgres, PG_SCHEMA } from "./lib/pg-env.mjs";
import { hashPassword, passwordProblem } from "../src/worker/lib/password.ts";

const args = process.argv.slice(2);
const VALUE_FLAGS = new Set(["--name", "--env", "--persist-to"]);
const email = (args.find((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(args[i - 1])) ?? "").trim().toLowerCase();
const name = args.includes("--name") ? String(args[args.indexOf("--name") + 1] ?? "").trim() : "";
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error("Usage: node scripts/staff-password.mjs <email> [--name \"Full name\"] [--remote [--env production]]");
  process.exit(2);
}

/** Reads one line without echoing it (falls back to a plain line when input is piped). */
function askHidden(prompt) {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    return new Promise((resolve) => {
      let data = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (c) => (data += c));
      stdin.on("end", () => resolve(data.split(/\r?\n/)[0] ?? ""));
    });
  }
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    let buf = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.off("data", onData);
          stdin.setRawMode(false);
          stdin.pause();
          process.stdout.write("\n");
          return resolve(buf);
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else if (ch >= " ") buf += ch;
      }
    };
    stdin.on("data", onData);
  });
}

const target = targetFromArgs(args);
const pgUrl = !target.remote && dbEngine() === "postgres" ? databaseUrl() : null;
let db;

async function main() {
  console.log(`Database: ${pgUrl ? `PostgreSQL ${describeTarget(pgUrl)}, schema ${PG_SCHEMA}` : describeD1(target)}`);
  db = pgUrl ? await openPostgres(pgUrl) : await openD1(target);
  const found = (await db.all("SELECT id, name, role, status FROM users WHERE email = ?", email))[0];
  if (!found) {
    const { n } = (await db.all("SELECT COUNT(*) AS n FROM users"))[0];
    if (Number(n) > 0) throw new Error("No staff account with this email. The owner adds staff in the admin panel (Staff users) and sets their password there.");
    if (!name) throw new Error('This store has no staff yet, so this email will become the owner. Add their name: --name "Full name"');
  }
  console.log(found ? `Staff member: ${found.name} (${found.role}${found.status === "active" ? "" : `, ${found.status}`})` : `New owner: ${name}`);

  const password = await askHidden("New password: ");
  const problem = passwordProblem(password, email);
  if (problem) throw new Error(problem);
  if (process.stdin.isTTY && (await askHidden("Type it again: ")) !== password) throw new Error("The two passwords don't match. Nothing was changed.");

  const hash = await hashPassword(password);
  const now = new Date().toISOString();
  const user = "(SELECT id FROM users WHERE email = ?)";
  const res = await db.batch([
    ...(found ? [] : [["INSERT INTO users (email, name, role, status, created_at, updated_at) VALUES (?, ?, 'owner', 'active', ?, ?)", email, name.slice(0, 100), now, now]]),
    [`UPDATE users SET password_hash = ?, password_changed_at = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ${user}`, hash, now, now, email],
    [`UPDATE sessions SET revoked_at = ? WHERE user_id = ${user} AND revoked_at IS NULL`, now, email],
    [`INSERT INTO audit_logs (actor_type, actor_label, source, action, resource_type, resource_id, outcome, detail, created_at)
      SELECT 'system', 'staff-password script', 'cli', ?, 'user', CAST(id AS TEXT), 'success', ?, ? FROM users WHERE email = ?`,
      found ? "user.password_set" : "user.create", found ? "Password set from the terminal" : "First owner created from the terminal", now, email],
  ]);
  const signedOut = res[found ? 1 : 2].changes;
  console.log(`Password saved.${signedOut ? ` Signed out of ${signedOut} session${signedOut === 1 ? "" : "s"}.` : ""} Sign in at /admin/login with ${email}.`);
}

main()
  .catch((e) => {
    console.error(`Not changed: ${pgUrl ? maskSecrets(e.message, pgUrl) : e.message}`);
    process.exitCode = 1;
  })
  .finally(() => db?.close().catch(() => {}));
