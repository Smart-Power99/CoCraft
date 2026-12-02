import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { coCraftEnv } from "../server/src/shared/env.mjs";

const api = coCraftEnv().COCRAFT_API_URL || "http://127.0.0.1:4318";

export default defineConfig({
  root: "hosted",
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5174,
    proxy: {
      "/api": {
        target: api,
        changeOrigin: true,
        timeout: 0,
        proxyTimeout: 0,
        configure(proxy) {
          proxy.on("proxyReq", (upstream, request) => {
            if (request.headers.origin === "http://" + request.headers.host) {
              upstream.setHeader("Origin", new URL(api).origin);
            }
          });
          proxy.on("proxyRes", (proxyRes, _req, res) => {
            proxyRes.on("aborted", () => {
              if (!res.writableEnded) res.end();
            });
          });
        },
      },
    },
  },
  build: {
    outDir: "../dist-hosted",
    emptyOutDir: true,
    target: "safari16.4",
  },
});
