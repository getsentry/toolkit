import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** The wizard's shared code and the e2e harness, which every macOS job runs. */
const SHARED_PATHS = [
  "packages/cli/src/commands/wizard.ts",
  "packages/cli/src/lib/wizard/run.ts",
  "packages/cli/src/lib/wizard/utils/",
  "packages/cli/test/wizard-e2e/utils.ts",
  ".github/workflows/wizard-e2e.yml",
];

/**
 * The files whose changes run each macOS job in wizard-e2e.yml, by job id.
 * A path ending in `/` stands for every file under it. macOS runners are slow
 * and expensive, so a job skips changes to the other wizards.
 */
export const MACOS_E2E_PATHS = {
  "react-native-ios": [
    ...SHARED_PATHS,
    "packages/cli/src/lib/wizard/react-native/",
    "packages/cli/test/wizard-e2e/react-native-ios.test.ts",
    "packages/cli/test/wizard-e2e/test-applications/react-native-test-app/",
  ],
  // The iOS test checks the debug files upload with the mock Sentry API's
  // upload store, which global-setup.ts adds.
  ios: [
    ...SHARED_PATHS,
    "packages/cli/src/lib/wizard/apple/",
    "packages/cli/test/wizard-e2e/ios.test.ts",
    "packages/cli/test/wizard-e2e/test-applications/ios-test-app/",
    "packages/cli/test/wizard-e2e/global-setup.ts",
    "packages/cli/test/mocks/upload-store.ts",
  ],
  // The test adds a second hosted test target with the unit tests' fixture.
  "apple-snapshots": [
    ...SHARED_PATHS,
    "packages/cli/src/lib/wizard/apple/",
    "packages/cli/test/wizard-e2e/apple-snapshots.test.ts",
    "packages/cli/test/wizard-e2e/test-applications/apple-snapshots-test-app/",
    "packages/cli/test/lib/wizard/apple/snapshots/hosted-test-target-fixture.ts",
  ],
};

/** Whether any of `files` is one of `paths`. */
export function touchesPaths(files, paths) {
  return files.some((file) =>
    paths.some((path) =>
      path.endsWith("/") ? file.startsWith(path) : file === path,
    ),
  );
}

/**
 * Which macOS jobs run, by job id: all of them on a manual run, and
 * otherwise each one whose {@link MACOS_E2E_PATHS} `base...head` changes.
 * Without a usable base, such as on a branch's first push, all of them run.
 */
export function macosJobsToRun({ eventName, base, head, diff }) {
  const runAll =
    eventName === "workflow_dispatch" || !base || /^0+$/.test(base);
  const files = runAll ? [] : diff(base, head);
  return Object.fromEntries(
    Object.entries(MACOS_E2E_PATHS).map(([job, paths]) => [
      job,
      runAll || touchesPaths(files, paths),
    ]),
  );
}

/** The files `base...head` changes, from the checkout's full history. */
function changedFiles(base, head) {
  const output = execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", `${base}...${head}`],
    { encoding: "utf8" },
  );
  return output.split("\0").filter(Boolean);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const jobs = macosJobsToRun({
    eventName: process.env.GITHUB_EVENT_NAME,
    base: process.env.BASE_SHA,
    head: process.env.HEAD_SHA,
    diff: changedFiles,
  });
  for (const [job, run] of Object.entries(jobs)) {
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `${job}=${run}\n`);
    }
    console.log(`Run the macOS ${job} wizard e2e job: ${run}`);
  }
}
