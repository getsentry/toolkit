import assert from "node:assert/strict";
import test from "node:test";
import { buildScope } from "./build-scope.mjs";
import { buildProjects } from "./ci-projects.mjs";

const projects = buildProjects([
  {
    path: "packages/cli",
    manifest: {
      name: "sentry",
      dependencies: { "@sentry/http": "workspace:*" },
      optionalDependencies: { "@sentry/cli-sqlite-wasm": "workspace:*" },
    },
  },
  {
    path: "packages/cli-sqlite-wasm",
    manifest: { name: "@sentry/cli-sqlite-wasm" },
  },
  { path: "packages/http", manifest: { name: "@sentry/http" } },
  {
    path: "packages/mcp-server",
    manifest: {
      name: "@sentry/mcp-server",
      sentryCi: { dependencies: ["sentry"] },
    },
  },
  {
    path: "packages/wizard",
    manifest: {
      name: "@sentry/wizard",
      dependencies: { sentry: "workspace:*" },
    },
  },
]);
const workspaces = [
  { path: "packages/cli", cli: true, includePaths: ["packages/mcp-server"] },
  { path: "packages/cli-sqlite-wasm", cli: false, includePaths: [] },
  { path: "packages/http", cli: false, includePaths: [] },
  { path: "packages/wizard", cli: false, includePaths: [] },
];
const scope = (changedFiles) =>
  buildScope({ projects, changedFiles, workspaces });

test("builds only the library whose files changed", () => {
  assert.deepEqual(scope(["packages/wizard/package.json"]), {
    cli: false,
    libraries: ["packages/wizard"],
  });
});

test("builds the consumers of a changed dependency", () => {
  assert.deepEqual(scope(["packages/http/src/index.ts"]), {
    cli: true,
    libraries: ["packages/cli-sqlite-wasm", "packages/http", "packages/wizard"],
  });
});

test("builds the CLI for a package its release ships", () => {
  assert.deepEqual(scope(["packages/mcp-server/package.json"]), {
    cli: true,
    libraries: ["packages/cli-sqlite-wasm"],
  });
});

test("builds nothing for shared docs", () => {
  assert.deepEqual(scope(["docs/README.md"]), { cli: false, libraries: [] });
});

test("builds everything for files outside every package", () => {
  const everything = {
    cli: true,
    libraries: ["packages/cli-sqlite-wasm", "packages/http", "packages/wizard"],
  };
  assert.deepEqual(scope([".github/workflows/build.yml"]), everything);
  assert.deepEqual(scope(null), everything);
});
