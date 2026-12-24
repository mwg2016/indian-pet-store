import { defineConfig } from "drizzle-kit";

// Generates plain SQL files that `wrangler d1 migrations apply` runs (dev, staging and production alike).
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/schema.ts",
  out: "./migrations",
});
