/// <reference types="vitest" />
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: ["**/*.ts"],
    },
    globalSetup: ["src/test-utils/build-mocks.ts"],
    server: {
      deps: {
        // Load the mocks package's build natively instead of transforming it
        // through Vite for every test file.
        external: [/mcp-server-mocks\/dist\//],
      },
    },
    setupFiles: [
      "dotenv/config",
      "src/test-setup.ts",
      "src/test-utils/structured-output-guard.ts",
    ],
  },
});
