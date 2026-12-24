/// <reference types="vitest" />
import path from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig } from "vitest/config";

const mocksSrc = path.resolve(import.meta.dirname, "../mcp-server-mocks/src");

export default defineConfig({
  resolve: {
    alias: {
      "@sentry/mcp-server-mocks/payloads": path.join(mocksSrc, "payloads.ts"),
      "@sentry/mcp-server-mocks/utils": path.join(mocksSrc, "utils.ts"),
      "@sentry/mcp-server-mocks": path.join(mocksSrc, "index.ts"),
    },
  },
  test: {
    include: ["**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      include: ["**/*.ts"],
    },
    // Load the aliased mocks TypeScript source natively in Node instead of
    // transforming it through Vite's module runner in every test file.
    execArgv: [
      "--experimental-strip-types",
      "--import",
      pathToFileURL(
        path.resolve(
          import.meta.dirname,
          "../../scripts/strip-types-resolve.mjs",
        ),
      ).href,
    ],
    server: {
      deps: {
        external: [/mcp-server-mocks\/src\//],
      },
    },
    setupFiles: [
      "dotenv/config",
      "src/test-setup.ts",
      "src/test-utils/structured-output-guard.ts",
      "src/test-utils/instant-retry.ts",
    ],
  },
});
