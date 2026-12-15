import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import {
  checkFileContents,
  checkFileDoesNotExist,
  checkIfExpoBundles,
  checkPackageJson,
  createIsolatedTestEnv,
  getWizardCommand,
  KEYS,
  withEnv,
} from "./utils.js";
import { TEST_ARGS } from "./constants.js";

describe("Expo", () => {
  let wizardExitCode: number;

  const { projectDir, cleanup } = createIsolatedTestEnv("expo-test-app");

  beforeAll(async () => {
    wizardExitCode = await withEnv({ cwd: projectDir })
      .defineInteraction()
      .whenAsked("Please select your package manager.")
      .respondWith(KEYS.ENTER) // npm
      .expectOutput("Installing @sentry/react-native")
      .expectOutput("Installed @sentry/react-native", {
        timeout: 300_000, // installs the whole app, which can take a while in CI
      })
      .expectOutput("Added Sentry.init to src/app/_layout.tsx")
      .expectOutput("Added Sentry.wrap to src/app/_layout.tsx")
      .expectOutput("Added Sentry Expo plugin to app.json")
      .expectOutput("Written .env.local")
      .expectOutput("Created metro.config.js with Sentry configuration")
      .expectOutput(
        "Detected Expo Continuous Native Generation (CNG) setup. Skipping native files patching.",
      )
      // stdin isn't a terminal, so the wizard skips "Have you successfully
      // sent a test event?"
      .expectOutput("Sentry is set up!")
      .run([
        ...getWizardCommand("react-native"),
        "--tracing",
        "--profiling",
        "--logs",
        "--replay",
        "--feedback",
        "--no-mcp",
      ]);
  });

  afterAll(() => {
    cleanup();
  });

  test("exits with exit code 0", () => {
    expect(wizardExitCode).toBe(0);
  });

  test("package.json is updated correctly", () => {
    checkPackageJson(projectDir, "@sentry/react-native");
  });

  test("root layout initializes Sentry and wraps the root component", () => {
    checkFileContents(`${projectDir}/src/app/_layout.tsx`, [
      "import * as Sentry from '@sentry/react-native';",
      `dsn: '${TEST_ARGS.PROJECT_DSN}'`,
      "tracesSampleRate: 1.0",
      "profilesSampleRate: 1.0",
      "enableLogs: true",
      "replaysSessionSampleRate: 0.1",
      "replaysOnErrorSampleRate: 1",
      "integrations: [Sentry.mobileReplayIntegration(), Sentry.feedbackIntegration()]",
      "export default Sentry.wrap(function RootLayout() {",
    ]);
  });

  test("app.json has the configured Sentry Expo plugin", () => {
    const appJson = JSON.parse(
      readFileSync(`${projectDir}/app.json`, "utf-8"),
    ) as { expo: { plugins: unknown[] } };
    expect(appJson.expo.plugins).toContainEqual([
      "@sentry/react-native/expo",
      {
        url: new URL(inject("sentryUrl")).href,
        project: TEST_ARGS.PROJECT_SLUG,
        organization: TEST_ARGS.ORG_SLUG,
      },
    ]);
  });

  test("metro.config.js uses the Sentry Expo config", () => {
    checkFileContents(
      `${projectDir}/metro.config.js`,
      `const { getSentryExpoConfig } = require("@sentry/react-native/metro");

const config = getSentryExpoConfig(__dirname);

module.exports = config;`,
    );
  });

  test(".env.local has the auth token and is gitignored", () => {
    checkFileContents(
      `${projectDir}/.env.local`,
      `SENTRY_AUTH_TOKEN=${TEST_ARGS.AUTH_TOKEN}`,
    );
    const ignored = spawnSync("git", ["check-ignore", "-q", ".env.local"], {
      cwd: projectDir,
    });
    expect(ignored.status).toBe(0);
  });

  test("native files are not patched", () => {
    checkFileDoesNotExist(`${projectDir}/ios`);
    checkFileDoesNotExist(`${projectDir}/android`);
    checkFileDoesNotExist(`${projectDir}/.env.sentry-build-plugin`);
  });

  test("android project is bundled correctly", async () => {
    await checkIfExpoBundles(projectDir, "android");
  });

  test("ios project is bundled correctly", async () => {
    await checkIfExpoBundles(projectDir, "ios");
  });

  test("web project is bundled correctly", async () => {
    await checkIfExpoBundles(projectDir, "web");
  });
});
