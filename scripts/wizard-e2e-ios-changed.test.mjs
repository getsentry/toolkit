import assert from "node:assert/strict";
import test from "node:test";
import {
  MACOS_E2E_PATHS,
  macosJobsToRun,
  touchesPaths,
} from "./wizard-e2e-ios-changed.mjs";

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

/** `macosJobsToRun` for a pull request that changes `files`. */
const jobsFor = (files) =>
  macosJobsToRun({
    eventName: "pull_request",
    base: BASE,
    head: HEAD,
    diff: () => files,
  });

const SHARED = [
  "packages/cli/src/commands/wizard.ts",
  "packages/cli/src/lib/wizard/run.ts",
  "packages/cli/src/lib/wizard/utils/clack/prompts.ts",
  "packages/cli/test/wizard-e2e/utils.ts",
  ".github/workflows/wizard-e2e.yml",
];

test("runs every job for the wizard's shared code", () => {
  for (const file of SHARED) {
    assert.deepEqual(jobsFor([file]), {
      "react-native-ios": true,
      ios: true,
      "apple-snapshots": true,
    });
  }
});

test("runs only react-native-ios for the React Native wizard, its test, and app", () => {
  for (const file of [
    "packages/cli/src/lib/wizard/react-native/xcode.ts",
    "packages/cli/test/wizard-e2e/react-native-ios.test.ts",
    "packages/cli/test/wizard-e2e/test-applications/react-native-test-app/ios/Podfile",
  ]) {
    assert.deepEqual(jobsFor([file]), {
      "react-native-ios": true,
      ios: false,
      "apple-snapshots": false,
    });
  }
});

test("runs ios and apple-snapshots for the Apple wizard", () => {
  for (const file of [
    "packages/cli/src/lib/wizard/apple/templates.ts",
    "packages/cli/src/lib/wizard/apple/snapshots/apple-snapshots-wizard.ts",
  ]) {
    assert.deepEqual(jobsFor([file]), {
      "react-native-ios": false,
      ios: true,
      "apple-snapshots": true,
    });
  }
});

test("runs only ios for its test, app, and upload mock", () => {
  for (const file of [
    "packages/cli/test/wizard-e2e/ios.test.ts",
    "packages/cli/test/wizard-e2e/test-applications/ios-test-app/Sources/MainApp.swift",
    "packages/cli/test/wizard-e2e/global-setup.ts",
    "packages/cli/test/mocks/upload-store.ts",
  ]) {
    assert.deepEqual(jobsFor([file]), {
      "react-native-ios": false,
      ios: true,
      "apple-snapshots": false,
    });
  }
});

test("runs only apple-snapshots for its test, app, and target fixture", () => {
  for (const file of [
    "packages/cli/test/wizard-e2e/apple-snapshots.test.ts",
    "packages/cli/test/wizard-e2e/test-applications/apple-snapshots-test-app/ProjectTests/ProjectTests.swift",
    "packages/cli/test/lib/wizard/apple/snapshots/hosted-test-target-fixture.ts",
  ]) {
    assert.deepEqual(jobsFor([file]), {
      "react-native-ios": false,
      ios: false,
      "apple-snapshots": true,
    });
  }
});

test("skips other wizards, tests, and apps", () => {
  assert.deepEqual(
    jobsFor([
      "packages/cli/src/lib/wizard/nextjs/nextjs-wizard.ts",
      "packages/cli/src/lib/wizard/run.test.ts",
      "packages/cli/test/wizard-e2e/react-native.test.ts",
      "packages/cli/test/wizard-e2e/test-applications/react-native-test-app-2/App.tsx",
      "packages/cli/test/wizard-e2e/test-applications/ios-test-app-2/Project.swift",
      "packages/cli/test/wizard-e2e/utils.ts.orig",
      "packages/cli/test/mocks/routes.ts",
      "packages/cli/test/lib/wizard/apple/snapshots/snapshot-test-file.test.ts",
    ]),
    { "react-native-ios": false, ios: false, "apple-snapshots": false },
  );
});

test("a path ending in / matches only files under it", () => {
  assert.equal(
    touchesPaths(
      ["packages/cli/src/lib/wizard/apple-snapshots.ts"],
      ["packages/cli/src/lib/wizard/apple/"],
    ),
    false,
  );
});

test("compares the pull request's base and head", () => {
  const calls = [];
  macosJobsToRun({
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

test("runs every job on manual dispatch and without a base", () => {
  const diff = () => assert.fail("no diff needed");
  const all = Object.fromEntries(
    Object.keys(MACOS_E2E_PATHS).map((job) => [job, true]),
  );
  for (const options of [
    { eventName: "workflow_dispatch", base: BASE },
    { eventName: "push", base: "0".repeat(40) },
    { eventName: "push", base: "" },
  ]) {
    assert.deepEqual(macosJobsToRun({ ...options, head: HEAD, diff }), all);
  }
});
