import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addSentryInit,
  addSentryInitWithSdkImport,
  getSentryInitPlainTextSnippet,
  shouldSetUpReactNavigation,
  swapNavigationContainer,
} from "../../../../src/lib/wizard/react-native/javascript.js";
import { terminal } from "../../../../src/lib/wizard/utils/clack/prompts.js";

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  step: vi.fn(),
  success: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@clack/prompts", () => ({
  select: mocks.select,
  isCancel: () => false,
  log: {
    step: mocks.step,
    success: mocks.success,
    warn: mocks.warn,
    error: vi.fn(),
  },
}));

const DOCS_URL =
  "https://docs.sentry.io/platforms/react-native/tracing/instrumentation/react-navigation/";

describe("React Navigation integration in Sentry.init", () => {
  it("adds the integration on its own", () => {
    const snippet = getSentryInitPlainTextSnippet({
      dsn: "dsn",
      enableTracing: true,
      enableReactNavigation: true,
    });

    expect(snippet).toContain(
      "  integrations: [Sentry.reactNavigationIntegration()],\n",
    );
  });

  it("adds the integration after Replay and Feedback", () => {
    const snippet = getSentryInitPlainTextSnippet({
      dsn: "dsn",
      enableTracing: true,
      enableSessionReplay: true,
      enableFeedbackWidget: true,
      enableReactNavigation: true,
    });

    expect(snippet).toContain(
      "  integrations: [Sentry.mobileReplayIntegration(), Sentry.feedbackIntegration(), Sentry.reactNavigationIntegration()],\n",
    );
  });

  it("writes the same Sentry.init as before without React Navigation", () => {
    expect(
      getSentryInitPlainTextSnippet({
        dsn: "dsn",
        enableSessionReplay: true,
        enableFeedbackWidget: true,
      }),
    ).toContain(
      "  integrations: [Sentry.mobileReplayIntegration(), Sentry.feedbackIntegration()],\n",
    );
    expect(getSentryInitPlainTextSnippet({ dsn: "dsn" })).not.toContain(
      "integrations",
    );
  });
});

describe("shouldSetUpReactNavigation", () => {
  const reactNavigation = { "@react-navigation/native": "^7.1.0" };

  it("sets it up with Tracing and React Navigation", () => {
    expect(
      shouldSetUpReactNavigation(true, { dependencies: reactNavigation }),
    ).toBe(true);
  });

  it("skips it when Tracing is off", () => {
    expect(
      shouldSetUpReactNavigation(false, { dependencies: reactNavigation }),
    ).toBe(false);
  });

  it("skips it with Expo Router, whose integration the SDK adds by default", () => {
    expect(
      shouldSetUpReactNavigation(true, {
        dependencies: { ...reactNavigation, "expo-router": "~5.0.0" },
      }),
    ).toBe(false);
  });

  it("skips it without React Navigation", () => {
    expect(
      shouldSetUpReactNavigation(true, {
        dependencies: { "react-native": "0.79.0" },
      }),
    ).toBe(false);
  });
});

describe("swapNavigationContainer", () => {
  const SWAP = { isTypeScript: false, sdkVersion: "^8.39.0" };

  it("keeps the props and children", () => {
    const input = `import * as React from 'react';
import { NavigationContainer } from '@react-navigation/native';

export default function App() {
  return (
    <NavigationContainer
      ref={navigationRef}
      theme={MyTheme}
      linking={linking}
      onReady={() => {
        console.log('ready');
      }}
    >
      <Stack.Navigator>
        <Stack.Screen name="Home" component={Home} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
`;

    expect(swapNavigationContainer(input, SWAP))
      .toBe(`import * as React from 'react';

export default function App() {
  return (
    <Sentry.NavigationContainer
      ref={navigationRef}
      theme={MyTheme}
      linking={linking}
      onReady={() => {
        console.log('ready');
      }}
    >
      <Stack.Navigator>
        <Stack.Screen name="Home" component={Home} />
      </Stack.Navigator>
    </Sentry.NavigationContainer>
  );
}
`);
  });

  it("swaps an aliased import", () => {
    const input = `import { NavigationContainer as NavContainer } from '@react-navigation/native';

const App = () => (
  <NavContainer>
    <Tabs />
  </NavContainer>
);
`;

    expect(swapNavigationContainer(input, SWAP)).toBe(`const App = () => (
  <Sentry.NavigationContainer>
    <Tabs />
  </Sentry.NavigationContainer>
);
`);
  });

  it("keeps the other names in the import", () => {
    const input = `import {
  DefaultTheme,
  NavigationContainer,
  useNavigation,
} from '@react-navigation/native';

const App = () => <NavigationContainer theme={DefaultTheme}><Tabs /></NavigationContainer>;
`;

    const output = swapNavigationContainer(input, SWAP);

    expect(output).toContain(
      "<Sentry.NavigationContainer theme={DefaultTheme}><Tabs /></Sentry.NavigationContainer>",
    );
    expect(output).toMatch(
      /import \{\s*DefaultTheme,\s*useNavigation,?\s*\} from '@react-navigation\/native';/,
    );
    expect(output).not.toMatch(/^\s*NavigationContainer,/m);
  });

  it("keeps the import when something else uses NavigationContainer", () => {
    const input = `import { NavigationContainer } from '@react-navigation/native';

type Props = React.ComponentProps<typeof NavigationContainer>;
const App = () => <NavigationContainer><Tabs /></NavigationContainer>;
`;

    const output = swapNavigationContainer(input, SWAP);

    expect(output).toContain(
      "import { NavigationContainer } from '@react-navigation/native';",
    );
    expect(output).toContain(
      "<Sentry.NavigationContainer><Tabs /></Sentry.NavigationContainer>",
    );
  });

  it("swaps a self-closing container", () => {
    const input = `import { NavigationContainer } from '@react-navigation/native';

const App = () => <NavigationContainer children={<Tabs />} />;
`;

    expect(swapNavigationContainer(input, SWAP))
      .toBe(`const App = () => <Sentry.NavigationContainer children={<Tabs />} />;
`);
  });

  it("leaves a NavigationContainer from another package alone", () => {
    const input = `import { NavigationContainer } from './my-navigation';

const App = () => <NavigationContainer><Tabs /></NavigationContainer>;
`;

    expect(swapNavigationContainer(input, SWAP)).toBeUndefined();
  });
});

describe("addSentryInit with React Navigation", () => {
  const originalCwd = process.cwd();
  let dir: string;
  let output: string[];

  const sdk = { sdkVersion: "^8.39.0" };
  const options = { dsn: "dsn", enableTracing: true };

  /** Everything the wizard printed, without colors. */
  function printed(): string {
    const logged = [mocks.step, mocks.warn, mocks.success].flatMap((log) =>
      log.mock.calls.map((call) => String(call[0])),
    );
    return stripVTControlCharacters([...logged, ...output].join("\n"));
  }

  function writeApp(name: string, source: string): string {
    const appPath = join(dir, name);
    writeFileSync(appPath, source);
    return appPath;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // A person at a terminal confirms the manual Sentry.init step.
    vi.spyOn(terminal, "attached").mockReturnValue(true);
    output = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      output.push(String(chunk));
      return true;
    });
    dir = mkdtempSync(join(tmpdir(), "rn-wizard-navigation-"));
    process.chdir(dir);
    mocks.select.mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.chdir(originalCwd);
    rmSync(dir, { recursive: true, force: true });
  });

  const APP = `import * as React from 'react';
import { NavigationContainer, DefaultTheme } from '@react-navigation/native';

export default function App() {
  return (
    <NavigationContainer theme={DefaultTheme} onReady={() => {}}>
      <RootStack />
    </NavigationContainer>
  );
}
`;

  it("adds the integration and swaps the container", async () => {
    const appPath = writeApp("App.tsx", APP);

    await addSentryInit(options, sdk);

    const written = readFileSync(appPath, "utf-8");
    expect(written).toContain(
      "integrations: [Sentry.reactNavigationIntegration()],",
    );
    expect(written).toContain(
      "<Sentry.NavigationContainer theme={DefaultTheme} onReady={() => {}}>",
    );
    expect(written).toContain("</Sentry.NavigationContainer>");
    expect(written).toContain(
      "import { DefaultTheme } from '@react-navigation/native';",
    );
    expect(printed()).toContain(
      "Replaced NavigationContainer with Sentry.NavigationContainer in App.tsx.",
    );
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it("changes nothing when the App file already includes Sentry", async () => {
    const source = `import * as Sentry from '@sentry/react-native';\n${APP}`;
    const appPath = writeApp("App.tsx", source);

    await addSentryInit(options, sdk);

    expect(readFileSync(appPath, "utf-8")).toBe(source);
    expect(mocks.select).not.toHaveBeenCalled();
    expect(printed()).not.toContain("NavigationContainer");
  });

  it("writes what it wrote before without React Navigation", async () => {
    const appPath = writeApp("App.tsx", APP);

    await addSentryInit(options);

    expect(readFileSync(appPath, "utf-8")).toBe(
      addSentryInitWithSdkImport(APP, options),
    );
    expect(mocks.select).not.toHaveBeenCalled();
    expect(printed()).not.toContain("NavigationContainer");
  });

  /** The message for an App file that the wizard added `Sentry.init` to. */
  const ADDED =
    "The wizard added Sentry.reactNavigationIntegration(), but the navigation container still has to be registered with Sentry for navigation transactions to be recorded. See " +
    DOCS_URL;

  /** Checks that `appPath` has the integration and its original container. */
  function expectIntegrationOnly(appPath: string, container: string): void {
    const written = readFileSync(appPath, "utf-8");
    expect(written).toContain(
      "integrations: [Sentry.reactNavigationIntegration()],",
    );
    expect(written).toContain(container);
    expect(written).not.toContain("Sentry.NavigationContainer");
    expect(printed()).toContain(ADDED);
    expect(mocks.select).not.toHaveBeenCalled();
  }

  it("doesn't swap when the App file doesn't render NavigationContainer", async () => {
    const appPath = writeApp(
      "App.tsx",
      `import * as React from 'react';
import { Tabs } from './tabs';

export default function App() {
  return <Tabs />;
}
`,
    );

    await addSentryInit(options, sdk);

    expectIntegrationOnly(appPath, "return <Tabs />;");
  });

  it("doesn't swap in an app laid out like React Navigation's template", async () => {
    // github.com/react-navigation/template: `createStaticNavigation` runs in
    // src/navigation/index.tsx, and App.tsx only renders <Navigation />.
    const appPath = writeApp(
      "App.tsx",
      `import { Assets as NavigationAssets } from '@react-navigation/elements';
import { DarkTheme, DefaultTheme } from '@react-navigation/native';
import { Asset } from 'expo-asset';
import * as SplashScreen from 'expo-splash-screen';
import * as React from 'react';
import { useColorScheme } from 'react-native';
import { Navigation } from './src/navigation';

Asset.loadAsync([...NavigationAssets]);

SplashScreen.preventAutoHideAsync();

export function App() {
  const colorScheme = useColorScheme();

  const theme = colorScheme === 'dark' ? DarkTheme : DefaultTheme;

  return (
    <Navigation
      theme={theme}
      linking={{
        enabled: 'auto',
        prefixes: ['helloworld://'],
      }}
      onReady={() => {
        SplashScreen.hideAsync();
      }}
    />
  );
}
`,
    );

    await addSentryInit(options, sdk);

    expectIntegrationOnly(appPath, "<Navigation\n      theme={theme}");
    expect(printed()).not.toContain("<NavigationContainer");
  });

  it("doesn't swap when the App file renders more than one NavigationContainer", async () => {
    const appPath = writeApp(
      "App.js",
      `import * as React from 'react';
import { NavigationContainer } from '@react-navigation/native';

export default function App({ signedIn }) {
  return signedIn ? (
    <NavigationContainer><AppStack /></NavigationContainer>
  ) : (
    <NavigationContainer><AuthStack /></NavigationContainer>
  );
}
`,
    );

    await addSentryInit(options, sdk);

    expectIntegrationOnly(
      appPath,
      "<NavigationContainer><AuthStack /></NavigationContainer>",
    );
  });

  it("doesn't swap with an SDK older than 8.13.0", async () => {
    const appPath = writeApp("App.tsx", APP);

    await addSentryInit(options, { sdkVersion: "8.12.0" });

    expectIntegrationOnly(appPath, "<NavigationContainer theme={DefaultTheme}");
  });

  it("doesn't swap when the SDK version is unknown", async () => {
    const appPath = writeApp("App.tsx", APP);

    await addSentryInit(options, { sdkVersion: undefined });

    expectIntegrationOnly(appPath, "<NavigationContainer theme={DefaultTheme}");
  });

  it("doesn't swap when it would leave a TypeScript callback untyped", async () => {
    const appPath = writeApp(
      "App.tsx",
      APP.replace(
        "onReady={() => {}}",
        "onStateChange={(state) => console.log(state?.routes)}",
      ),
    );

    await addSentryInit(options, sdk);

    expectIntegrationOnly(appPath, "<NavigationContainer theme={DefaultTheme}");
  });

  it("swaps typed TypeScript callbacks, and untyped ones in JavaScript", async () => {
    const callbacks = `onStateChange={(state: NavigationState | undefined) => {}} documentTitle={{ formatter: (options = {}) => 'x' }}`;
    const tsPath = writeApp(
      "App.tsx",
      APP.replace("onReady={() => {}}", callbacks),
    );

    await addSentryInit(options, sdk);

    expect(readFileSync(tsPath, "utf-8")).toContain(
      `<Sentry.NavigationContainer theme={DefaultTheme} ${callbacks}>`,
    );

    rmSync(tsPath);
    const jsPath = writeApp(
      "App.js",
      APP.replace("onReady={() => {}}", "onStateChange={(state) => {}}"),
    );

    await addSentryInit(options, sdk);

    expect(readFileSync(jsPath, "utf-8")).toContain(
      "<Sentry.NavigationContainer theme={DefaultTheme} onStateChange={(state) => {}}>",
    );
  });

  it("prints the integration in the Sentry.init snippet when there is no App file", async () => {
    await addSentryInit(options, sdk);

    expect(mocks.select).toHaveBeenCalledOnce();
    expect(printed()).toContain(
      "integrations: [Sentry.reactNavigationIntegration()],",
    );
    expect(printed()).toContain(
      "For React Navigation, the navigation container still has to be registered with Sentry",
    );
    expect(printed()).not.toContain("The wizard added");
  });

  it("doesn't swap when Sentry.init isn't written", async () => {
    const source = `const { NavigationContainer } = require('@react-navigation/native');
module.exports = () => <NavigationContainer />;
`;
    const appPath = writeApp("App.js", source);

    await addSentryInit(options, sdk);

    expect(readFileSync(appPath, "utf-8")).toBe(source);
    expect(mocks.select).toHaveBeenCalledOnce();
    expect(printed()).toContain(
      "integrations: [Sentry.reactNavigationIntegration()],",
    );
    expect(printed()).toContain(
      "For React Navigation, the navigation container",
    );
    expect(printed()).not.toContain("The wizard added");
  });
});
