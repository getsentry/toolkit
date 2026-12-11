import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  checkFileContents,
  checkIfReactNativeBundles,
  checkIfTypeChecks,
  commitAll,
  createIsolatedTestEnv,
  getWizardCommand,
  KEYS,
  withEnv,
} from "./utils.js";

/** The same answers as `react-native.test.ts`: Tracing, Replay and Feedback on. */
const ANSWER_FLAGS = [
  "--tracing",
  "--profiling",
  "--logs",
  "--replay",
  "--feedback",
  "--run-formatters",
  "--no-mcp",
];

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

/** Add React Navigation to the copy of the app in `projectDir`, and commit it. */
function addReactNavigation(projectDir: string): void {
  const packageJsonPath = join(projectDir, "package.json");
  const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
    dependencies: Record<string, string>;
  };
  packageJson.dependencies["@react-navigation/native"] = "^7.1.0";
  writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
  writeFileSync(join(projectDir, "App.tsx"), APP_WITH_NAVIGATION);
  commitAll(projectDir);
}

describe("React Native with React Navigation", () => {
  let wizardExitCode: number;

  const { projectDir, cleanup } = createIsolatedTestEnv(
    "react-native-test-app",
  );

  beforeAll(async () => {
    addReactNavigation(projectDir);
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
      .expectOutput("Added Sentry.wrap to App.tsx")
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
      `import {
  createNavigationContainerRef,
  DefaultTheme,
} from '@react-navigation/native';`,
      `    <Sentry.NavigationContainer
      ref={navigationRef}
      theme={DefaultTheme}
      linking={linking}
      onReady={() => console.log('Navigation is ready')}
    >
      <SafeAreaProvider>`,
      `      </SafeAreaProvider>
    </Sentry.NavigationContainer>`,
      "export default Sentry.wrap(App);",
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

  test("android project is bundled correctly", async () => {
    await checkIfReactNativeBundles(projectDir, "android");
  });

  test("ios project is bundled correctly", async () => {
    await checkIfReactNativeBundles(projectDir, "ios");
  });

  describe("second run", () => {
    let secondRunExitCode: number;

    beforeAll(async () => {
      commitAll(projectDir);
      secondRunExitCode = await withEnv({ cwd: projectDir })
        .defineInteraction()
        .expectOutput("App.tsx already includes Sentry. We won't add it again.")
        .expectOutput("Sentry is set up!")
        .run([
          ...getWizardCommand("react-native"),
          ...ANSWER_FLAGS,
          "--no-update-packages",
        ]);
    });

    test("exits with exit code 0", () => {
      expect(secondRunExitCode).toBe(0);
    });

    test("changes no files", () => {
      const status = spawnSync("git", ["status", "--porcelain"], {
        cwd: projectDir,
        encoding: "utf-8",
      });
      expect(status.stdout).toBe("");
    });
  });
});
