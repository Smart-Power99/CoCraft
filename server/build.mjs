import { build } from "esbuild";
await build({
  entryPoints: [new URL("src/index.mjs", import.meta.url).pathname],
  outfile: new URL("dist/index.mjs", import.meta.url).pathname,
  platform: "node",
  target: "node24",
  format: "esm",
  bundle: true,
  legalComments: "eof",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
