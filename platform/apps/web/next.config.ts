import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // No image processing on Workers: product photos are compressed in the browser before upload.
  images: { unoptimized: true },
  poweredByHeader: false,
};

export default nextConfig;

// Lets `next dev` use the Worker bindings from wrangler.jsonc.
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
initOpenNextCloudflareForDev();
