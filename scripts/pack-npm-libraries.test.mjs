import assert from "node:assert/strict";
import test from "node:test";
import { libraryWorkspaces } from "./pack-npm-libraries.mjs";

const configs = {
  "packages/cli": { artifactProvider: { name: "github" } },
  "packages/http": {},
  "packages/logger": {},
};

test("lists workspaces that use the default artifact provider", () => {
  assert.deepEqual(
    libraryWorkspaces(Object.keys(configs), (workspace) => configs[workspace]),
    ["packages/http", "packages/logger"],
  );
});

test("fails when there is nothing to pack", () => {
  assert.throws(() =>
    libraryWorkspaces(["packages/cli"], () => configs["packages/cli"]),
  );
});
