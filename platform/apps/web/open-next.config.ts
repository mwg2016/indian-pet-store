import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// Phase 0: pages are built ahead of time (SSG) and read from Workers static assets. No R2, KV,
// queue or tag cache, so nothing here needs a paid add-on. ISR with R2 is evaluated in the report.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});
