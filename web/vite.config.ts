import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { coCraftEnv } from "../server/src/shared/env.mjs";

const api = coCraftEnv().COCRAFT_API_URL || "http://127.0.0.1:4317";

export default defineConfig({
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    proxy: {
      "/api": {
        target: api,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (upstream, request) => {
            if (request.headers.origin === "http://" + request.headers.host) {
              upstream.setHeader("Origin", new URL(api).origin);
            }
          });
        },
      },
    },
  },
  build: { target: "safari16.4" },
});
