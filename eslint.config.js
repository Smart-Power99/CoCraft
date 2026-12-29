import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "apps/web/vendor/leibox/",
      "**/node_modules/",
      "**/dist/",
      "**/.turbo/",
      "apps/server/drizzle/",
      // The bundled LeiBox engine includes generated browser code.
      "apps/web/src/components/leibox/ai-generating/AiImageGenerationEngine.js",
      "apps/web/src/components/leibox/deep-agent-composer/DeepAgentComposerEngine.js",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.mjs"],
    languageOptions: { globals: { process: "readonly" } },
  },
);
