import {
  addSentryInitWithSdkImport,
  checkAndWrapRootComponent,
  doesContainSentryWrap,
  doesJsCodeIncludeSdkSentryImport,
  SentryWrapResult,
} from "../../../../src/lib/wizard/react-native/javascript.js";
import { generateCode, parseModule } from "magicast";
import type { namedTypes as t } from "ast-types";
import { describe, expect, it } from "vitest";

describe("react-native javascript", () => {
  describe("addSentryInitWithSdkImport", () => {
    it("ignores import-like text after the last semicolon-less import", () => {
      const input = `import React from 'react'
import {
  "default-export" as Thing,
} from "./thing"

// import this later "maybe"
const label = "import 'x'"
const App = () => <Thing label={label} />
`;

      const output = addSentryInitWithSdkImport(input, { dsn: "dsn" });

      expect(output.indexOf("Sentry.init(")).toBeGreaterThan(
        output.indexOf('} from "./thing"'),
      );
      expect(output.indexOf("Sentry.init(")).toBeLessThan(
        output.indexOf("// import this later"),
      );
    });

    it("adds sentry init under the last import when imports have no semicolons", () => {
      const input = `import * as React from 'react'
import {
  View,
} from "react-native"

const App = () => <View />
`;

      const output = addSentryInitWithSdkImport(input, { dsn: "dsn" });

      expect(output).toMatch(
        /^import \{\n {2}View,\n\} from "react-native"\nimport \* as Sentry from '@sentry\/react-native';\n\nSentry\.init\(\{\n {2}dsn: 'dsn',/m,
      );
      expect(output).toContain("});\n\nconst App = () => <View />\n");
    });

    it("adds sdk import and sentry init under last import in the file", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      const expectedOutput = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'dsn',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: false,

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(addSentryInitWithSdkImport(input, { dsn: "dsn" })).toBe(
        expectedOutput,
      );
    });

    it("adds sdk import and sentry init under last import in the file and enables session replay", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      const expectedOutput = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'dsn',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: false,

  // Define how likely Replay events are sampled.
  // This sets the sample rate to be 10%. You may want this to be 100% while
  // in development and sample at a lower rate in production
  replaysSessionSampleRate: 0.1,

  // Define how likely Replay events are sampled when an error occurs.
  replaysOnErrorSampleRate: 1,
  integrations: [Sentry.mobileReplayIntegration()],

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(
        addSentryInitWithSdkImport(input, {
          dsn: "dsn",
          enableSessionReplay: true,
        }),
      ).toBe(expectedOutput);
    });

    it("adds sdk import and sentry init under last import in the file and enables feedback widget", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      const expectedOutput = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'dsn',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: false,
  integrations: [Sentry.feedbackIntegration()],

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(
        addSentryInitWithSdkImport(input, {
          dsn: "dsn",
          enableFeedbackWidget: true,
        }),
      ).toBe(expectedOutput);
    });

    it("adds sdk import and sentry init under last import in the file and enables logs", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      const expectedOutput = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'dsn',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: true,

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(
        addSentryInitWithSdkImport(input, {
          dsn: "dsn",
          enableLogs: true,
        }),
      ).toBe(expectedOutput);
    });

    it("adds sdk import and sentry init with logs disabled", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      const expectedOutput = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'dsn',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: false,

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(
        addSentryInitWithSdkImport(input, {
          dsn: "dsn",
          enableLogs: false,
        }),
      ).toBe(expectedOutput);
    });

    it("adds sdk import and sentry init under last import in the file and enables session replay and feedback widget", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      const expectedOutput = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'dsn',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: false,

  // Define how likely Replay events are sampled.
  // This sets the sample rate to be 10%. You may want this to be 100% while
  // in development and sample at a lower rate in production
  replaysSessionSampleRate: 0.1,

  // Define how likely Replay events are sampled when an error occurs.
  replaysOnErrorSampleRate: 1,
  integrations: [Sentry.mobileReplayIntegration(), Sentry.feedbackIntegration()],

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(
        addSentryInitWithSdkImport(input, {
          dsn: "dsn",
          enableSessionReplay: true,
          enableFeedbackWidget: true,
        }),
      ).toBe(expectedOutput);
    });

    it("adds sdk import and sentry init with all features enabled", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      const expectedOutput = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'dsn',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: true,

  // Define how likely Replay events are sampled.
  // This sets the sample rate to be 10%. You may want this to be 100% while
  // in development and sample at a lower rate in production
  replaysSessionSampleRate: 0.1,

  // Define how likely Replay events are sampled when an error occurs.
  replaysOnErrorSampleRate: 1,
  integrations: [Sentry.mobileReplayIntegration(), Sentry.feedbackIntegration()],

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(
        addSentryInitWithSdkImport(input, {
          dsn: "dsn",
          enableSessionReplay: true,
          enableFeedbackWidget: true,
          enableLogs: true,
        }),
      ).toBe(expectedOutput);
    });

    it("adds sdk import and sentry init with logs enabled and other features disabled", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      const expectedOutput = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'dsn',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // Enable Logs
  enableLogs: true,

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(
        addSentryInitWithSdkImport(input, {
          dsn: "dsn",
          enableSessionReplay: false,
          enableFeedbackWidget: false,
          enableLogs: true,
        }),
      ).toBe(expectedOutput);
    });

    it("does not add sdk import and sentry init in the file without imports", () => {
      const input = `export const test = 'test';`;
      expect(addSentryInitWithSdkImport(input, { dsn: "dsn" })).toBe(input);
    });

    it("does not add sdk import and sentry init in the empty file", () => {
      const input = "";
      expect(addSentryInitWithSdkImport(input, { dsn: "dsn" })).toBe(input);
    });
  });

  describe("tracing", () => {
    const app = `import React from 'react';\n`;

    it("adds tracesSampleRate with a note to lower it in production", () => {
      const output = addSentryInitWithSdkImport(app, {
        dsn: "dsn",
        enableTracing: true,
      });

      expect(output).toContain(`  sendDefaultPii: true,

  // Define how likely traces are sampled. Adjust this value in production, or use tracesSampler for greater control.
  tracesSampleRate: 1.0,

  // Enable Logs`);
    });

    it("leaves tracesSampleRate out when tracing is off", () => {
      const output = addSentryInitWithSdkImport(app, { dsn: "dsn" });

      expect(output).not.toContain("tracesSampleRate");
      expect(output).toContain(`  sendDefaultPii: true,

  // Enable Logs`);
    });
  });

  describe("profiling", () => {
    const app = `import React from 'react';\n`;

    it("adds profilesSampleRate after tracesSampleRate with a note to adjust it in production", () => {
      const output = addSentryInitWithSdkImport(app, {
        dsn: "dsn",
        enableTracing: true,
        enableProfiling: true,
      });

      expect(output).toContain(`  tracesSampleRate: 1.0,

  // Profiles a share of sampled traces. Adjust this value in production.
  profilesSampleRate: 1.0,

  // Enable Logs`);
      expect(output).not.toContain("_experiments");
    });

    it("leaves profilesSampleRate out when profiling is off", () => {
      const output = addSentryInitWithSdkImport(app, {
        dsn: "dsn",
        enableTracing: true,
      });

      expect(output).not.toContain("profilesSampleRate");
      expect(output).toContain(`  tracesSampleRate: 1.0,

  // Enable Logs`);
    });
  });

  describe("doesJsCodeIncludeSdkSentryImport", () => {
    it("returns true if code has sdk import", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
import * as Sentry from '@sentry/react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(
        doesJsCodeIncludeSdkSentryImport(input, {
          sdkPackageName: "@sentry/react-native",
        }),
      ).toBe(true);
    });

    it("returns true if code has sdk require", () => {
      const input = `import * as React from 'react';

const test = 'test';

import { View } from 'react-native';
const Sentry = require('@sentry/react-native');

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`;

      expect(
        doesJsCodeIncludeSdkSentryImport(input, {
          sdkPackageName: "@sentry/react-native",
        }),
      ).toBe(true);
    });

    it("returns false if code does not have sdk import", () => {
      const input = `export const test = 'test';`;
      expect(
        doesJsCodeIncludeSdkSentryImport(input, {
          sdkPackageName: "@sentry/react-native",
        }),
      ).toBe(false);
    });

    it("returns false for empty file", () => {
      const input = "";
      expect(
        doesJsCodeIncludeSdkSentryImport(input, {
          sdkPackageName: "@sentry/react-native",
        }),
      ).toBe(false);
    });
  });

  describe("addSentryWrap", () => {
    it("wraps the root app component", () => {
      const mod = parseModule(`import * as React from 'react';
import * as Sentry from '@sentry/react-native';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default App;`);

      const expectedOutput = `import * as React from 'react';
import * as Sentry from '@sentry/react-native';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default Sentry.wrap(App);`;

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.Success);
      expect(generateCode(mod.$ast).code).toBe(expectedOutput);
    });

    it("wraps a wrapped root app component", () => {
      const mod = parseModule(`import * as React from 'react';
import * as Sentry from '@sentry/react-native';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default AnotheWrapper.wrap(App);`);

      const expectedOutput = `import * as React from 'react';
import * as Sentry from '@sentry/react-native';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default Sentry.wrap(AnotheWrapper.wrap(App));`;

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.Success);
      expect(generateCode(mod.$ast).code).toBe(expectedOutput);
    });

    it("wraps a root app named function", () => {
      const mod = parseModule(`import * as Sentry from '@sentry/react-native';

export default function RootLayout() {
  return (
    <View>
      Test App
    </View>
  );
}`);

      const expectedOutput = `import * as Sentry from '@sentry/react-native';

export default Sentry.wrap(function RootLayout() {
  return (
    <View>
      Test App
    </View>
  );
});`;

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.Success);
      expect(generateCode(mod.$ast).code).toBe(expectedOutput);
    });

    it("wraps a wrapped root app named function", () => {
      const mod = parseModule(`import * as Sentry from '@sentry/react-native';

export default Another.wrapper(function RootLayout() {
  return (
    <View>
      Test App
    </View>
  );
});`);

      const expectedOutput = `import * as Sentry from '@sentry/react-native';

export default Sentry.wrap(Another.wrapper(function RootLayout() {
  return (
    <View>
      Test App
    </View>
  );
}));`;

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.Success);
      expect(generateCode(mod.$ast).code).toBe(expectedOutput);
    });

    it("wraps a root app anonymous function", () => {
      const mod = parseModule(`import * as Sentry from '@sentry/react-native';

export default () => {
  return (
    <View>
      Test App
    </View>
  );
}`);

      const expectedOutput = `import * as Sentry from '@sentry/react-native';

export default Sentry.wrap(() => {
  return (
    <View>
      Test App
    </View>
  );
});`;

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.Success);
      expect(generateCode(mod.$ast).code).toBe(expectedOutput);
    });

    it("wraps a wrapped root app anonymous function", () => {
      const mod = parseModule(`import * as Sentry from '@sentry/react-native';

export default Another.wrap(() => {
  return (
    <View>
      Test App
    </View>
  );
});`);

      const expectedOutput = `import * as Sentry from '@sentry/react-native';

export default Sentry.wrap(Another.wrap(() => {
  return (
    <View>
      Test App
    </View>
  );
}));`;

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.Success);
      expect(generateCode(mod.$ast).code).toBe(expectedOutput);
    });

    it("wraps a complex root function", () => {
      // This is the default export for a new Expo 52 project
      const mod =
        parseModule(`import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import 'react-native-reanimated';

import { useColorScheme } from '@/hooks/useColorScheme';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'https://sentry.io/123',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  const [loaded] = useFonts({
    SpaceMono: require("../assets/fonts/SpaceMono-Regular.ttf.js"),
  });

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="+not-found" />
      </Stack>
      <StatusBar style="auto" />
    </ThemeProvider>
  );
}
`);

      const expectedOutput = `import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import 'react-native-reanimated';

import { useColorScheme } from '@/hooks/useColorScheme';
import * as Sentry from '@sentry/react-native';

Sentry.init({
  dsn: 'https://sentry.io/123',

  // Adds more context data to events (IP address, cookies, user, etc.)
  // For more information, visit: https://docs.sentry.io/platforms/react-native/data-management/data-collected/
  sendDefaultPii: true,

  // uncomment the line below to enable Spotlight (https://cli.sentry.dev/commands/local/)
  // spotlight: __DEV__,
});

// Prevent the splash screen from auto-hiding before asset loading is complete.
SplashScreen.preventAutoHideAsync();

export default Sentry.wrap(function RootLayout() {
  const colorScheme = useColorScheme();
  const [loaded] = useFonts({
    SpaceMono: require("../assets/fonts/SpaceMono-Regular.ttf.js"),
  });

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="+not-found" />
      </Stack>
      <StatusBar style="auto" />
    </ThemeProvider>
  );
});`;

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.Success);
      expect(generateCode(mod.$ast).code).toBe(expectedOutput);
    });

    it("wraps a root app anonymous complex function", () => {
      const mod = parseModule(`import * as Sentry from '@sentry/react-native';

export default () => {
  const colorScheme = useColorScheme();
  const [loaded] = useFonts({
    SpaceMono: require("../assets/fonts/SpaceMono-Regular.ttf.js"),
  });

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="+not-found" />
      </Stack>
      <StatusBar style="auto" />
    </ThemeProvider>
  );
}`);

      const expectedOutput = `import * as Sentry from '@sentry/react-native';

export default Sentry.wrap(() => {
  const colorScheme = useColorScheme();
  const [loaded] = useFonts({
    SpaceMono: require("../assets/fonts/SpaceMono-Regular.ttf.js"),
  });

  useEffect(() => {
    if (loaded) {
      SplashScreen.hideAsync();
    }
  }, [loaded]);

  if (!loaded) {
    return null;
  }

  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="+not-found" />
      </Stack>
      <StatusBar style="auto" />
    </ThemeProvider>
  );
});`;

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.Success);
      expect(generateCode(mod.$ast).code).toBe(expectedOutput);
    });

    it("wraps a default class export", () => {
      const mod = parseModule(`import * as Sentry from '@sentry/react-native';

export default class RootLayout extends React.Component {
  render() {
    return (
      <View>
        Test App
      </View>
    );
  }
}`);

      const expectedOutput = `import * as Sentry from '@sentry/react-native';

export default Sentry.wrap(class RootLayout extends React.Component {
  render() {
    return (
      <View>
        Test App
      </View>
    );
  }
});`;

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.Success);
      expect(generateCode(mod.$ast).code).toBe(expectedOutput);
    });

    it("does not wrap a root app component if not found", () => {
      const input = `import * as React from 'react';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export { App };`;
      const mod = parseModule(input);

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.NotFound);
      expect(generateCode(mod.$ast).code).toBe(input);
    });

    it("does not wrap a root app component if already wrapped", () => {
      const input = `import * as React from 'react';
import * as Sentry from '@sentry/react-native';

import { View } from 'react-native';

const App = () => {
  return (
    <View>
      Test App
    </View>
  );
};

export default Sentry.wrap(App);`;
      const mod = parseModule(input);

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.AlreadyWrapped);
      expect(generateCode(mod.$ast).code).toBe(input);
    });

    it("does not wrap the root app component in an empty file", () => {
      const mod = parseModule(``);

      const result = checkAndWrapRootComponent(mod);

      expect(result).toBe(SentryWrapResult.NotFound);
      expect(generateCode(mod.$ast).code).toBe(``);
    });
  });

  it("does detect Sentry.wrap if exists", () => {
    const mod = parseModule(`export default Sentry.wrap(App);`);

    const result = doesContainSentryWrap(mod.$ast as t.Program);

    expect(result).toBeTruthy();
  });

  it("does not detect Sentry.wrap if not present", () => {
    const mod = parseModule(`export default App;`);

    const result = doesContainSentryWrap(mod.$ast as t.Program);

    expect(result).toBeFalsy();
  });
});
