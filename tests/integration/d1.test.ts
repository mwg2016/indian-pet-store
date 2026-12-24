// The services on a real local D1 (workerd, the same SQLite as Cloudflare), on a throwaway database: a temporary
// folder gets the migrations, and is deleted afterwards. The tests themselves are in services.suite.ts.
//   npm run test:d1   (about half a minute; starts workerd once)      npm run test:db   (D1 and PostgreSQL)
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe } from "vitest";
import { getPlatformProxy } from "wrangler";
import { createDb } from "../../src/worker/lib/db";
import { integrationEnabled, ownerCtx, serviceSuite, testEnv } from "./services.suite";

const ROOT = resolve(__dirname, "../..");

describe.skipIf(!integrationEnabled || process.env.npm_lifecycle_event === "test:pg")("D1", () => {
  serviceSuite("services on local D1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "petstore-d1-test-"));
    execFileSync(process.execPath, [join(ROOT, "node_modules/wrangler/bin/wrangler.js"), "d1", "migrations", "apply", "pet-care", "--local", "--persist-to", dir], { cwd: ROOT, stdio: "ignore" });
    const proxy = await getPlatformProxy<{ D1: D1Database }>({ configPath: join(ROOT, "wrangler.jsonc"), persist: { path: join(dir, "v3") } });
    const env = testEnv(createDb({ D1: proxy.env.D1 }), { D1: proxy.env.D1 });
    return {
      ctx: await ownerCtx(env),
      dispose: async () => {
        await proxy.dispose();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }, { beforeAll, afterAll });
});
