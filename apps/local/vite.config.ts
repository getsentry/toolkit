import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    sentryVitePlugin({
      org: "sentry",
      project: "cli-local-website",
      // Builds without a token, such as local and CI builds, skip it. The
      // plugin turns on hidden source maps itself and removes them after the
      // upload, so none are deployed.
      disable: !process.env["SENTRY_AUTH_TOKEN"],
      telemetry: false,
    }),
  ],
  resolve: {
    alias: {
      "@": resolve(dirname(fileURLToPath(import.meta.url)), "./src"),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  test: {
    environment: "jsdom",
    setupFiles: "./src/test-setup.ts",
  },
});
