import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, inject, test } from "vitest";
import {
  checkEnvBuildPlugin,
  checkFileContents,
  checkIfReactNativeBundles,
  checkIfTypeChecks,
  checkPackageJson,
  commitAll,
  createIsolatedTestEnv,
  getWizardCommand,
  KEYS,
  withEnv,
} from "./utils.js";
import { TEST_ARGS } from "./constants.js";

/**
 * Answers to every question the wizard asks on Linux, except the package
 * manager. It skips `pod install` off macOS, and "Have you successfully sent
 * a test event?" because stdin isn't a terminal.
 */
const ANSWER_FLAGS = [
  "--tracing",
  "--profiling",
  "--logs",
  "--replay",
  "--feedback",
  "--run-formatters",
  "--no-mcp",
];

const PBXPROJ = "ios/ReactNativeTestApp.xcodeproj/project.pbxproj";

/** How many times `text` appears in the project file `file`. */
function countIn(projectDir: string, file: string, text: string): number {
  return readFileSync(`${projectDir}/${file}`, "utf-8").split(text).length - 1;
}

describe("React Native", () => {
  let wizardExitCode: number;

  const { projectDir, cleanup } = createIsolatedTestEnv(
    "react-native-test-app",
  );

  beforeAll(async () => {
    wizardExitCode = await withEnv({ cwd: projectDir })
      .defineInteraction()
      .whenAsked("Please select your package manager.")
      .respondWith(KEYS.ENTER) // npm
      .expectOutput("Installing @sentry/react-native")
      .expectOutput("Installed @sentry/react-native", {
        timeout: 300_000, // installs the whole app, which can take a while in CI
      })
      .expectOutput("Added Sentry.init to App.tsx")
      .expectOutput("Added Sentry.wrap to App.tsx")
      .expectOutput("Added Sentry Metro plugin to metro.config.js")
      .expectOutput("Patched Build phase Bundle React Native code and images")
      .expectOutput("Added Build phase Upload Debug Symbols to Sentry")
      .expectOutput(`Xcode project ${PBXPROJ} changes saved`)
      .expectOutput(
        "Added default org and project to android/sentry.properties for you to test uploading source maps locally.",
      )
      .expectOutput("Added Sentry RN Gradle Plugin to app/build.gradle")
      .expectOutput(
        "The wizard put the auth token in .env.sentry-build-plugin, which is gitignored.",
      )
      .expectOutput("formatters: yes (--run-formatters)")
      .expectOutput("Sentry is set up!")
      .run([...getWizardCommand("react-native"), ...ANSWER_FLAGS]);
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

  test("App.tsx initializes Sentry and wraps the root component", () => {
    checkFileContents(`${projectDir}/App.tsx`, [
      "import * as Sentry from '@sentry/react-native';",
      `dsn: '${TEST_ARGS.PROJECT_DSN}'`,
      "tracesSampleRate: 1.0",
      "profilesSampleRate: 1.0",
      "enableLogs: true",
      "replaysSessionSampleRate: 0.1",
      "replaysOnErrorSampleRate: 1",
      // Prettier (--run-formatters) breaks the line the wizard writes.
      `integrations: [
    Sentry.mobileReplayIntegration(),
    Sentry.feedbackIntegration(),
  ],`,
      "export default Sentry.wrap(App);",
    ]);
  });

  test("metro.config.js wraps the config with withSentryConfig", () => {
    checkFileContents(`${projectDir}/metro.config.js`, [
      "const { withSentryConfig } = require('@sentry/react-native/metro');",
      `module.exports = withSentryConfig(
  mergeConfig(getDefaultConfig(__dirname), config),
);`,
    ]);
  });

  test("android/app/build.gradle applies sentry.gradle", () => {
    checkFileContents(
      `${projectDir}/android/app/build.gradle`,
      `apply from: new File(["node", "--print", "require.resolve('@sentry/react-native/package.json')"].execute().text.trim(), "../sentry.gradle")
android {`,
    );
  });

  test("Xcode project has the Sentry build phases", () => {
    checkFileContents(`${projectDir}/${PBXPROJ}`, [
      'SENTRY_XCODE=\\"$REACT_NATIVE_PATH/../@sentry/react-native/scripts/sentry-xcode.sh\\"',
      "/* Upload Debug Symbols to Sentry */ = {",
      "/scripts/sentry-xcode-debug-files.sh",
    ]);
  });

  test("sentry.properties have the org, project and URL, and no auth token", () => {
    for (const file of ["ios/sentry.properties", "android/sentry.properties"]) {
      const properties = readFileSync(`${projectDir}/${file}`, "utf-8");
      expect(properties).toContain(`defaults.org=${TEST_ARGS.ORG_SLUG}`);
      expect(properties).toContain(
        `defaults.project=${TEST_ARGS.PROJECT_SLUG}`,
      );
      expect(properties).toContain(
        `defaults.url=${new URL(inject("sentryUrl")).href}`,
      );
      expect(properties).not.toContain("auth.token");
    }
  });

  test(".env.sentry-build-plugin has the auth token and is gitignored", () => {
    checkEnvBuildPlugin(projectDir);
    const ignored = spawnSync(
      "git",
      ["check-ignore", "-q", ".env.sentry-build-plugin"],
      { cwd: projectDir },
    );
    expect(ignored.status).toBe(0);
  });

  test("Podfile doesn't get use_modular_headers! on React Native 0.79+", () => {
    expect(readFileSync(`${projectDir}/ios/Podfile`, "utf-8")).not.toContain(
      "use_modular_headers!",
    );
  });

  test("android project is bundled correctly", async () => {
    await checkIfReactNativeBundles(projectDir, "android");
  });

  test("ios project is bundled correctly", async () => {
    await checkIfReactNativeBundles(projectDir, "ios");
  });

  describe("second run", () => {
    let secondRunExitCode: number;
    let secondRunOutput: string;

    beforeAll(async () => {
      commitAll(projectDir);
      const interaction = withEnv({ cwd: projectDir })
        .defineInteraction()
        .expectOutput("update: no (--no-update-packages)")
        .expectOutput("App.tsx already includes Sentry. We won't add it again.")
        .expectOutput(
          "App.tsx already includes Sentry.wrap. We won't add it again.",
        )
        .expectOutput("metro.config.js already has the Sentry Metro plugin.")
        .expectOutput(
          "Build phase Bundle React Native code and images already includes Sentry.",
        )
        .expectOutput(
          "Build phase Upload Debug Symbols to Sentry already exists.",
        )
        .expectOutput("Android app/build.gradle file already includes Sentry.")
        .expectOutput("Sentry is set up!");
      secondRunExitCode = await interaction.run([
        ...getWizardCommand("react-native"),
        ...ANSWER_FLAGS,
        "--no-update-packages",
      ]);
      secondRunOutput = interaction.stdout;
    });

    test("exits with exit code 0", () => {
      expect(secondRunExitCode).toBe(0);
    });

    test("finds the bundle phase the first run patched", () => {
      expect(secondRunOutput).not.toContain(
        "Could not find Bundle React Native code and images build phase.",
      );
    });

    test("changes no files", () => {
      const status = spawnSync("git", ["status", "--porcelain"], {
        cwd: projectDir,
        encoding: "utf-8",
      });
      expect(status.stdout).toBe("");
    });

    test("doesn't add Sentry twice", () => {
      expect(countIn(projectDir, "App.tsx", "Sentry.init(")).toBe(1);
      expect(countIn(projectDir, "App.tsx", "Sentry.wrap(")).toBe(1);
      expect(countIn(projectDir, "metro.config.js", "withSentryConfig(")).toBe(
        1,
      );
      expect(
        countIn(projectDir, "android/app/build.gradle", "sentry.gradle"),
      ).toBe(1);
      expect(
        countIn(
          projectDir,
          PBXPROJ,
          "/* Upload Debug Symbols to Sentry */ = {",
        ),
      ).toBe(1);
      expect(countIn(projectDir, PBXPROJ, "sentry-xcode.sh")).toBe(1);
    });
  });
});

/**
 * `react-native-test-app`'s `App.tsx`, wrapped in React Navigation's
 * `NavigationContainer` with the props apps pass most often.
 */
const APP_WITH_NAVIGATION = `import { NewAppScreen } from '@react-native/new-app-screen';
import {
  createNavigationContainerRef,
  DefaultTheme,
  NavigationContainer,
} from '@react-navigation/native';
import { StatusBar, StyleSheet, useColorScheme, View } from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

const navigationRef = createNavigationContainerRef();
const linking = { prefixes: ['reactnativetestapp://'] };

function App() {
  const isDarkMode = useColorScheme() === 'dark';

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={DefaultTheme}
      linking={linking}
      onReady={() => console.log('Navigation is ready')}
    >
      <SafeAreaProvider>
        <StatusBar barStyle={isDarkMode ? 'light-content' : 'dark-content'} />
        <AppContent />
      </SafeAreaProvider>
    </NavigationContainer>
  );
}

function AppContent() {
  const safeAreaInsets = useSafeAreaInsets();

  return (
    <View style={styles.container}>
      <NewAppScreen
        templateFileName="App.tsx"
        safeAreaInsets={safeAreaInsets}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});

export default App;
`;

describe("React Native with React Navigation", () => {
  let wizardExitCode: number;

  const { projectDir, cleanup } = createIsolatedTestEnv(
    "react-native-test-app",
  );

  beforeAll(async () => {
    const packageJsonPath = join(projectDir, "package.json");
    const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
      dependencies: Record<string, string>;
    };
    packageJson.dependencies["@react-navigation/native"] = "^7.1.0";
    writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
    writeFileSync(join(projectDir, "App.tsx"), APP_WITH_NAVIGATION);
    commitAll(projectDir);

    wizardExitCode = await withEnv({ cwd: projectDir })
      .defineInteraction()
      .whenAsked("Please select your package manager.")
      .respondWith(KEYS.ENTER) // npm
      .expectOutput("Installed @sentry/react-native", {
        timeout: 300_000, // installs the whole app, which can take a while in CI
      })
      .expectOutput("Added Sentry.init to App.tsx")
      .expectOutput(
        "Replaced NavigationContainer with Sentry.NavigationContainer in App.tsx.",
      )
      .expectOutput("Sentry is set up!")
      .run([...getWizardCommand("react-native"), ...ANSWER_FLAGS]);
  });

  afterAll(() => {
    cleanup();
  });

  test("exits with exit code 0", () => {
    expect(wizardExitCode).toBe(0);
  });

  test("App.tsx adds the integration and swaps the container, keeping its props", () => {
    const appPath = `${projectDir}/App.tsx`;
    checkFileContents(appPath, [
      // Prettier (--run-formatters) breaks the line the wizard writes.
      `integrations: [
    Sentry.mobileReplayIntegration(),
    Sentry.feedbackIntegration(),
    Sentry.reactNavigationIntegration(),
  ],`,
      `    <Sentry.NavigationContainer
      ref={navigationRef}
      theme={DefaultTheme}
      linking={linking}
      onReady={() => console.log('Navigation is ready')}
    >`,
      "    </Sentry.NavigationContainer>",
    ]);
    expect(readFileSync(appPath, "utf-8")).not.toMatch(
      /<\/?NavigationContainer/,
    );
  });

  test("type-checks", async () => {
    // The app's tsconfig extends @react-native/typescript-config, which
    // lists Jest's types, and the app doesn't install them.
    await checkIfTypeChecks(projectDir, ["--types", "react-native"]);
  });
});
