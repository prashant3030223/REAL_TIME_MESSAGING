import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { visualizer } from "rollup-plugin-visualizer";

const tlsKeyPath = process.env.CONNECTSPHERE_TLS_KEY;
const tlsCertPath = process.env.CONNECTSPHERE_TLS_CERT;

if (Boolean(tlsKeyPath) !== Boolean(tlsCertPath)) {
  throw new Error("Set both CONNECTSPHERE_TLS_KEY and CONNECTSPHERE_TLS_CERT to enable HTTPS.");
}

const https = tlsKeyPath && tlsCertPath
  ? {
      key: readFileSync(tlsKeyPath),
      cert: readFileSync(tlsCertPath),
    }
  : undefined;
const analyzePlugin = process.env.ANALYZE === "true"
  ? visualizer({
      filename: process.env.ANALYZE_FILE ?? "dist/bundle-report.html",
      template: "treemap",
      gzipSize: true,
      brotliSize: true,
      open: false,
    })
  : undefined;

export default defineConfig({
  root: "apps/web",
  plugins: [react(), ...(analyzePlugin ? [analyzePlugin] : [])],
  server: {
    ...(https ? { https } : {}),
    proxy: {
      "/api": {
        target: "http://127.0.0.1:3001",
        changeOrigin: true,
      },
      "/ws": {
        target: "http://127.0.0.1:3001",
        ws: true,
        changeOrigin: true,
        rewriteWsOrigin: true,
      },
    },
  },
  preview: {
    ...(https ? { https } : {}),
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    cssCodeSplit: true,
    minify: true,
    sourcemap: false,
    target: "es2020",
    chunkSizeWarningLimit: 200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/pdf-lib/")) {
            return "vendor-pdf-lib";
          }
          if (id.includes("node_modules/react/") || id.includes("node_modules/react-dom/")) {
            return "vendor-react";
          }
          if (id.includes("node_modules/lucide-react/")) {
            return "vendor-icons";
          }
        },
      },
    },
  },
});
