import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Storefront + admin SPA. The Worker (wrangler dev, :8787 unless API_ORIGIN says otherwise) serves /api, /mcp, OAuth and webhooks.
const API = process.env.API_ORIGIN ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist/client", emptyOutDir: true, sourcemap: false },
  server: {
    port: 5173,
    proxy: {
      "/api": API,
      "/mcp": API,
      "/authorize": API,
      "/oauth": API,
      "/.well-known": API,
      "/webhooks": API,
      "/media": API,
      "/sitemap.xml": API,
      "/robots.txt": API
    }
  },
  test: undefined
} as any);
