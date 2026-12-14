import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * The files whose changes run the macOS React Native job in wizard-e2e.yml.
 * A path ending in `/` stands for every file under it. macOS runners are slow
 * and expensive, so the job skips changes to the other wizards.
 */
export const IOS_E2E_PATHS = [
  "packages/cli/src/commands/wizard.ts",
  "packages/cli/src/lib/wizard/run.ts",
  "packages/cli/src/lib/wizard/react-native/",
  "packages/cli/src/lib/wizard/utils/",
  "packages/cli/test/wizard-e2e/react-native-ios.test.ts",
  "packages/cli/test/wizard-e2e/utils.ts",
  "packages/cli/test/wizard-e2e/test-applications/react-native-test-app/",
  ".github/workflows/wizard-e2e.yml",
];

/** Whether any of `files` is one of {@link IOS_E2E_PATHS}. */
export function touchesIosE2e(files) {
  return files.some((file) =>
    IOS_E2E_PATHS.some((path) =>
      path.endsWith("/") ? file.startsWith(path) : file === path,
    ),
  );
}

/**
 * Whether the macOS job runs: always on a manual run, and otherwise when
 * `base...head` changes one of {@link IOS_E2E_PATHS}. Without a usable base,
 * such as on a branch's first push, it runs.
 */
export function shouldRunIosE2e({ eventName, base, head, diff }) {
  if (eventName === "workflow_dispatch" || !base || /^0+$/.test(base)) {
    return true;
  }
  return touchesIosE2e(diff(base, head));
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
  const run = shouldRunIosE2e({
    eventName: process.env.GITHUB_EVENT_NAME,
    base: process.env.BASE_SHA,
    head: process.env.HEAD_SHA,
    diff: changedFiles,
  });
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
  }
  console.log(`Run the macOS React Native wizard e2e job: ${run}`);
}
