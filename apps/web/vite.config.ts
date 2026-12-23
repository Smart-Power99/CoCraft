import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const target = process.env.COCRAFT_API_ORIGIN ?? "http://127.0.0.1:3000";
const api = [
  "/guest",
  "/auth",
  "/sessions",
  "/projects",
  "/runs",
  "/models",
  "/admin/model-connections",
  "/providers",
  "/images",
  "/skills",
  "/mcp",
  "/plugins",
  "/tools",
  "/health",
];

export default defineConfig({
  base: "/workbench/",
  plugins: [tailwindcss()],
  server: {
    proxy: Object.fromEntries(api.map((route) => [route, { target }])),
  },
});
