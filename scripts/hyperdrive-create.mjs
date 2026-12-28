#!/usr/bin/env node
// Creates the Cloudflare Hyperdrive config the deployed Worker uses to reach PostgreSQL (Aiven), from
// DATABASE_URL in .dev.vars (or the environment). The URL and its password are never printed or put in
// shell history. Needs `npx wrangler login` first.
//
//   node scripts/hyperdrive-create.mjs [name]          (default name: pet-store-db)
//
// Settings, and why:
//   --caching-disabled           Hyperdrive would otherwise serve read results up to 60 s old, so the admin
//                                could show a product, order or stock figure from before the last save.
//   --origin-connection-limit 5  The Aiven server allows 20 connections in all and is shared; Hyperdrive's
//                                default on the free plan is ~20, which could use them all up.
//   --sslmode require            Aiven only accepts encrypted connections.
//
// Then put the printed id in wrangler.jsonc → env.production.hyperdrive. To change these settings later:
// npx wrangler hyperdrive update <id> --origin-connection-limit 5 --caching-disabled
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { databaseUrl, describeTarget, maskSecrets, ROOT } from "./lib/pg-env.mjs";

const name = process.argv[2] ?? "pet-store-db";
const raw = databaseUrl();
const url = new URL(raw);
// libpq-style options (sslmode=…) are passed as flags below, not inside the connection string.
for (const k of [...url.searchParams.keys()]) url.searchParams.delete(k);

console.log(`Creating Hyperdrive "${name}" for ${describeTarget(raw)} …`);
// Run wrangler with node directly, without a shell: a password with & ^ % or quotes passes through untouched.
const wrangler = resolve(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const args = [wrangler, "hyperdrive", "create", name, `--connection-string=${url}`, "--caching-disabled", "--origin-connection-limit=5", "--sslmode=require"];
const r = spawnSync(process.execPath, args, { encoding: "utf8", cwd: ROOT });
const out = maskSecrets(`${r.stdout ?? ""}${r.stderr ?? ""}`, raw);
console.log(out.trim());
if (r.status !== 0) {
  console.error("\nHyperdrive was not created. If it says it could not connect, check the Aiven console → service → Allowed IP addresses (0.0.0.0/0 lets Cloudflare in).");
  process.exit(r.status ?? 1);
}
console.log('\nNext: copy the "id" above into wrangler.jsonc → env.production → hyperdrive (REPLACE_WITH_HYPERDRIVE_ID).');
