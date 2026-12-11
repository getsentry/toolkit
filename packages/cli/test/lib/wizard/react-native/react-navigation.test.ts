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
      reactNavigation: "inline",
    });

    expect(snippet).toContain(
      "  integrations: [Sentry.reactNavigationIntegration()],\n",
    );
    expect(snippet).not.toContain("navigationIntegration =");
  });

  it("adds the integration after Replay and Feedback", () => {
    const snippet = getSentryInitPlainTextSnippet({
      dsn: "dsn",
      enableTracing: true,
      enableSessionReplay: true,
      enableFeedbackWidget: true,
      reactNavigation: "inline",
    });

    expect(snippet).toContain(
      "  integrations: [Sentry.mobileReplayIntegration(), Sentry.feedbackIntegration(), Sentry.reactNavigationIntegration()],\n",
    );
  });

  it("declares a navigationIntegration constant for registerNavigationContainer", () => {
    const snippet = getSentryInitPlainTextSnippet({
      dsn: "dsn",
      enableTracing: true,
      enableSessionReplay: true,
      reactNavigation: "variable",
    });

    expect(snippet).toMatch(
      /^import \* as Sentry from '@sentry\/react-native';\n\nconst navigationIntegration = Sentry\.reactNavigationIntegration\(\);\n\nSentry\.init\(\{\n/,
    );
    expect(snippet).toContain(
      "  integrations: [Sentry.mobileReplayIntegration(), navigationIntegration],\n",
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

    expect(swapNavigationContainer(input)).toBe(`import * as React from 'react';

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

    expect(swapNavigationContainer(input)).toBe(`const App = () => (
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

    const output = swapNavigationContainer(input);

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

    const output = swapNavigationContainer(input);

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

    expect(swapNavigationContainer(input))
      .toBe(`const App = () => <Sentry.NavigationContainer children={<Tabs />} />;
`);
  });

  it("leaves a NavigationContainer from another package alone", () => {
    const input = `import { NavigationContainer } from './my-navigation';

const App = () => <NavigationContainer><Tabs /></NavigationContainer>;
`;

    expect(swapNavigationContainer(input)).toBeUndefined();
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

  it("prints the swap when the App file doesn't render NavigationContainer", async () => {
    const source = `import * as React from 'react';
import { Navigation } from './navigation';

export default function App() {
  return <Navigation />;
}
`;
    const appPath = writeApp("App.tsx", source);

    await addSentryInit(options, sdk);

    const written = readFileSync(appPath, "utf-8");
    expect(written).toContain(
      "integrations: [Sentry.reactNavigationIntegration()],",
    );
    expect(written).toContain("return <Navigation />;");
    expect(mocks.select).toHaveBeenCalledOnce();
    expect(printed()).toContain(
      "App.tsx doesn't render React Navigation's NavigationContainer.",
    );
    expect(printed()).toContain("<Sentry.NavigationContainer>");
    expect(printed()).toContain(DOCS_URL);
  });

  it("prints the swap when the App file renders more than one NavigationContainer", async () => {
    const source = `import * as React from 'react';
import { NavigationContainer } from '@react-navigation/native';

export default function App({ signedIn }) {
  return signedIn ? (
    <NavigationContainer><AppStack /></NavigationContainer>
  ) : (
    <NavigationContainer><AuthStack /></NavigationContainer>
  );
}
`;
    const appPath = writeApp("App.js", source);

    await addSentryInit(options, sdk);

    const written = readFileSync(appPath, "utf-8");
    expect(written).not.toContain("<Sentry.NavigationContainer>");
    expect(written).toContain(
      "integrations: [Sentry.reactNavigationIntegration()],",
    );
    expect(printed()).toContain(
      "App.js renders NavigationContainer more than once.",
    );
    expect(printed()).toContain("<Sentry.NavigationContainer>");
  });

  it("prints a ref and onReady for the static API", async () => {
    const source = `import * as React from 'react';
import { createStaticNavigation } from '@react-navigation/native';
import { RootStack } from './navigation';

const Navigation = createStaticNavigation(RootStack);

export default function App() {
  return <Navigation />;
}
`;
    const appPath = writeApp("App.tsx", source);

    await addSentryInit(options, sdk);

    const written = readFileSync(appPath, "utf-8");
    expect(written).toContain(
      "const navigationIntegration = Sentry.reactNavigationIntegration();",
    );
    expect(written).toContain("integrations: [navigationIntegration],");
    expect(written).toContain("return <Navigation />;");
    expect(printed()).toContain(
      "App.tsx uses React Navigation's static API (createStaticNavigation)",
    );
    expect(printed()).toContain("<Navigation\n  ref={navigationRef}");
    expect(printed()).toContain(
      "navigationIntegration.registerNavigationContainer(navigationRef);",
    );
  });

  it("prints the manual setup for an SDK without Sentry.NavigationContainer", async () => {
    const appPath = writeApp("App.tsx", APP);

    await addSentryInit(options, { sdkVersion: "8.12.0" });

    const written = readFileSync(appPath, "utf-8");
    expect(written).toContain("integrations: [navigationIntegration],");
    expect(written).toContain("<NavigationContainer theme={DefaultTheme}");
    expect(printed()).toContain(
      "@sentry/react-native@8.12.0 doesn't have Sentry.NavigationContainer (8.13.0 and later).",
    );
    expect(printed()).toContain("<NavigationContainer\n  ref={navigationRef}");
    expect(printed()).toContain(
      "navigationIntegration.registerNavigationContainer(navigationRef);",
    );
  });

  it("prints the manual setup when the SDK version is unknown", async () => {
    const appPath = writeApp("App.tsx", APP);

    await addSentryInit(options, { sdkVersion: undefined });

    expect(readFileSync(appPath, "utf-8")).not.toContain(
      "Sentry.NavigationContainer",
    );
    expect(printed()).toContain(
      "The wizard couldn't detect your @sentry/react-native version",
    );
  });

  it("prints the manual setup when the swap would break a TypeScript callback", async () => {
    const source = `import * as React from 'react';
import { NavigationContainer } from '@react-navigation/native';

export default function App() {
  return (
    <NavigationContainer onStateChange={(state) => console.log(state?.routes)}>
      <RootStack />
    </NavigationContainer>
  );
}
`;
    const appPath = writeApp("App.tsx", source);

    await addSentryInit(options, sdk);

    const written = readFileSync(appPath, "utf-8");
    expect(written).toContain("integrations: [navigationIntegration],");
    expect(written).toContain("<NavigationContainer onStateChange=");
    expect(printed()).toContain(
      "Swapping in Sentry.NavigationContainer would break type checking in App.tsx",
    );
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

  it("prints the swap and the integration when there is no App file", async () => {
    await addSentryInit(options, sdk);

    expect(mocks.select).toHaveBeenCalledTimes(2);
    expect(printed()).toContain(
      "integrations: [Sentry.reactNavigationIntegration()],",
    );
    expect(printed()).toContain("The wizard couldn't find your App file.");
    expect(printed()).toContain("<Sentry.NavigationContainer>");
  });

  it("prints the swap instead of making it when Sentry.init isn't written", async () => {
    const source = `const { NavigationContainer } = require('@react-navigation/native');
module.exports = () => <NavigationContainer />;
`;
    const appPath = writeApp("App.js", source);

    await addSentryInit(options, sdk);

    expect(readFileSync(appPath, "utf-8")).toBe(source);
    expect(mocks.select).toHaveBeenCalledTimes(2);
    expect(printed()).toContain(
      "integrations: [Sentry.reactNavigationIntegration()],",
    );
    expect(printed()).toContain("<Sentry.NavigationContainer>");
  });
});
