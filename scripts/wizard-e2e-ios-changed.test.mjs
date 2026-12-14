import assert from "node:assert/strict";
import test from "node:test";
import { shouldRunIosE2e, touchesIosE2e } from "./wizard-e2e-ios-changed.mjs";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

/** `shouldRunIosE2e` for a pull request that changes `files`. */
const runsFor = (files) =>
  shouldRunIosE2e({
    eventName: "pull_request",
    base: BASE,
    head: HEAD,
    diff: () => files,
  });

test("runs for the React Native wizard, its shared code, test, and app", () => {
  for (const file of [
    "packages/cli/src/commands/wizard.ts",
    "packages/cli/src/lib/wizard/run.ts",
    "packages/cli/src/lib/wizard/react-native/xcode.ts",
    "packages/cli/src/lib/wizard/utils/clack/prompts.ts",
    "packages/cli/test/wizard-e2e/react-native-ios.test.ts",
    "packages/cli/test/wizard-e2e/utils.ts",
    "packages/cli/test/wizard-e2e/test-applications/react-native-test-app/ios/Podfile",
    ".github/workflows/wizard-e2e.yml",
  ]) {
    assert.equal(touchesIosE2e([file]), true, file);
  }
});

test("skips other wizards, tests, and apps", () => {
  assert.equal(
    runsFor([
      "packages/cli/src/lib/wizard/nextjs/nextjs-wizard.ts",
      "packages/cli/src/lib/wizard/run.test.ts",
      "packages/cli/test/wizard-e2e/react-native.test.ts",
      "packages/cli/test/wizard-e2e/test-applications/react-native-test-app-2/App.tsx",
      "packages/cli/test/wizard-e2e/utils.ts.orig",
    ]),
    false,
  );
});

test("compares the pull request's base and head", () => {
  const calls = [];
  shouldRunIosE2e({
    eventName: "pull_request",
    base: BASE,
    head: HEAD,
    diff: (...args) => {
      calls.push(args);
      return [];
    },
  });
  assert.deepEqual(calls, [[BASE, HEAD]]);
});

test("always runs on manual dispatch and without a base", () => {
  const diff = () => assert.fail("no diff needed");
  for (const options of [
    { eventName: "workflow_dispatch", base: BASE },
    { eventName: "push", base: "0".repeat(40) },
    { eventName: "push", base: "" },
  ]) {
    assert.equal(shouldRunIosE2e({ ...options, head: HEAD, diff }), true);
  }
});
