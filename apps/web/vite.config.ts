import { readFileSync } from "node:fs";
import { buildSync } from "esbuild";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const target = process.env.COCRAFT_API_ORIGIN ?? "http://127.0.0.1:3000";
const api = [
  "/guest",
  "/auth",
  "/sessions",
  "/rooms",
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
  plugins: [
    tailwindcss(),
    {
      name: "offline-artifact-react",
      resolveId(id) {
        if (id === "virtual:artifact-react") return "\0" + id;
      },
      load(id) {
        if (id !== "\0virtual:artifact-react") return;
        const runtime = buildSync({
          stdin: {
            contents: 'export * as React from "react";export {createRoot} from "react-dom/client"',
            resolveDir: import.meta.dirname,
          },
          define: { "process.env.NODE_ENV": '"production"' },
          globalName: "ArtifactReact",
          bundle: true,
          minify: true,
          write: false,
          legalComments: "inline",
          // The standalone HTML export also distributes React, React DOM and Scheduler.
          banner: {
            js:
              "/*!\n" +
              readFileSync(new URL("./node_modules/react/LICENSE", import.meta.url), "utf8") +
              "\n*/",
          },
        }).outputFiles[0]!.text;
        return "export default " + JSON.stringify(runtime);
      },
    },
  ],
  server: {
    proxy: Object.fromEntries(api.map((route) => [route, { target }])),
  },
});
