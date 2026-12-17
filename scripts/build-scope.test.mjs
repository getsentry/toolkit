import assert from "node:assert/strict";
import test from "node:test";
import { buildScope } from "./build-scope.mjs";
import { buildProjects } from "./ci-projects.mjs";

const projects = buildProjects([
  {
    path: "packages/cli",
    manifest: {
      name: "sentry",
      optionalDependencies: { "@sentry/cli-sqlite-wasm": "workspace:*" },
    },
  },
  {
    path: "packages/cli-sqlite-wasm",
    manifest: { name: "@sentry/cli-sqlite-wasm" },
  },
  { path: "packages/http", manifest: { name: "@sentry/http" } },
  { path: "packages/wizard", manifest: { name: "@sentry/wizard" } },
]);
const scope = (affected) =>
  buildScope({ affected, cliPath: "packages/cli", projects });

test("builds only the affected libraries", () => {
  assert.deepEqual(scope(["packages/wizard"]), {
    cli: false,
    libraries: ["packages/wizard"],
  });
});

test("builds the CLI's optional dependency with the CLI", () => {
  assert.deepEqual(scope(["packages/cli", "packages/wizard"]), {
    cli: true,
    libraries: ["packages/cli-sqlite-wasm", "packages/wizard"],
  });
  assert.deepEqual(scope(["packages/cli", "packages/cli-sqlite-wasm"]), {
    cli: true,
    libraries: ["packages/cli-sqlite-wasm"],
  });
});

test("builds nothing when no workspace is affected", () => {
  assert.deepEqual(scope([]), { cli: false, libraries: [] });
});
