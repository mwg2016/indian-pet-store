// Export a remote D1 database to a timestamped SQL file (keep these off-site; they contain customer data).
// Usage: node scripts/backup-d1.mjs <production|staging> [outDir]
// Restore into a fresh database: npx wrangler d1 execute <pet-care|pet-care-staging> --remote --env <env> --file <backup.sql>
// For "undo the last few hours" use D1 Time Travel instead (see docs/DEPLOYMENT.md).
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const env = process.argv[2];
if (!["production", "staging"].includes(env)) {
  console.error("Usage: node scripts/backup-d1.mjs <production|staging> [outDir]");
  process.exit(1);
}
const outDir = process.argv[3] ?? "backups";
const name = env === "production" ? "pet-care" : "pet-care-staging"; // database_name in wrangler.jsonc
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const file = join(outDir, `petstore-${env}-${stamp}.sql`);
// Also record the Time Travel bookmark so this moment can be restored exactly.
try {
  const info = execFileSync("npx", ["wrangler", "d1", "time-travel", "info", name, "--env", env], { encoding: "utf8", shell: process.platform === "win32" });
  console.log(info.trim());
} catch {
  console.warn("Could not read the Time Travel bookmark (continuing with the export).");
}
execFileSync("npx", ["wrangler", "d1", "export", name, "--remote", "--env", env, "--output", file], { stdio: "inherit", shell: process.platform === "win32" });
console.log(`Backup written: ${file}`);
