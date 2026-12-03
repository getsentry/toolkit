import { describe, expect, it, vi } from "vitest";
import {
  getFastlaneSnippet,
  getObjcSnippet,
  getRunScriptTemplate,
  getSwiftSnippet,
  isSentryUploadScript,
  scriptInputPath,
  type SnippetOptions,
} from "../../../../src/lib/wizard/apple/templates.js";

vi.mock("../../../../src/lib/wizard/utils/clack/mcp-config.js", () => ({
  offerProjectScopedMcpConfig: vi.fn().mockResolvedValue(undefined),
}));

/** Tracing and profiling on; logs and Session Replay off. */
function snippetOptions(
  overrides: Partial<SnippetOptions> = {},
): SnippetOptions {
  return {
    dsn: "test-dsn",
    enableLogs: false,
    enableTracing: true,
    enableProfiling: true,
    enableReplay: false,
    ...overrides,
  };
}

describe("templates", () => {
  describe("getRunScriptTemplate", () => {
    const variations: {
      uploadSource: boolean;
      expectedScript: string;
    }[] = [
      {
        uploadSource: true,
        expectedScript: `# This script is responsible for uploading debug symbols and source context for Sentry.
# Xcode doesn't use your shell's PATH; add the Sentry CLI installer's and Homebrew's directories.
export PATH="$HOME/.local/bin:$HOME/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

export SENTRY_ORG=test-org
export SENTRY_PROJECT=test-project
# The check skips unrelated sentry binaries, such as the self-hosted Sentry server's.
if sentry debug-files --help >/dev/null 2>&1; then
  set -- sentry
elif command -v npx >/dev/null 2>&1; then
  # No installed Sentry CLI: run it from npm, downloaded on the first build.
  set -- npx --yes sentry
else
  echo "warning: Sentry CLI not installed. Install it with: curl https://cli.sentry.dev/install -fsS | bash (see https://cli.sentry.dev/getting-started/)"
  exit 0
fi
if ! ERROR=$("$@" debug-files upload --include-sources "$DWARF_DSYM_FOLDER_PATH" 2>&1 >/dev/null); then
  echo "warning: sentry - $ERROR"
fi
`,
      },
      {
        uploadSource: false,
        expectedScript: `# This script is responsible for uploading debug symbols and source context for Sentry.
# Xcode doesn't use your shell's PATH; add the Sentry CLI installer's and Homebrew's directories.
export PATH="$HOME/.local/bin:$HOME/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

export SENTRY_ORG=test-org
export SENTRY_PROJECT=test-project
# The check skips unrelated sentry binaries, such as the self-hosted Sentry server's.
if sentry debug-files --help >/dev/null 2>&1; then
  set -- sentry
elif command -v npx >/dev/null 2>&1; then
  # No installed Sentry CLI: run it from npm, downloaded on the first build.
  set -- npx --yes sentry
else
  echo "warning: Sentry CLI not installed. Install it with: curl https://cli.sentry.dev/install -fsS | bash (see https://cli.sentry.dev/getting-started/)"
  exit 0
fi
if ! ERROR=$("$@" debug-files upload "$DWARF_DSYM_FOLDER_PATH" 2>&1 >/dev/null); then
  echo "warning: sentry - $ERROR"
fi
`,
      },
    ];

    for (const variation of variations) {
      describe(`uploadSource: ${variation.uploadSource.toString()}`, () => {
        it("should return the correct script", () => {
          // -- Act --
          const script = getRunScriptTemplate(
            "test-org",
            "test-project",
            variation.uploadSource,
          );

          // -- Assert --
          expect(script).toBe(variation.expectedScript);
        });
      });
    }

    it("passes no --org or --project flags and never calls sentry-cli", () => {
      const script = getRunScriptTemplate("test-org", "test-project", true);

      expect(script).not.toMatch(/--org|--project|sentry-cli/);
    });
  });

  describe("isSentryUploadScript", () => {
    it("matches the generated v4 script", () => {
      expect(
        isSentryUploadScript(
          getRunScriptTemplate("test-org", "test-project", false),
        ),
      ).toBe(true);
    });

    it("matches an older sentry-cli upload phase", () => {
      expect(
        isSentryUploadScript(
          'sentry-cli debug-files upload "$DWARF_DSYM_FOLDER_PATH"',
        ),
      ).toBe(true);
    });

    it("does not match unrelated scripts", () => {
      expect(isSentryUploadScript("swiftlint lint")).toBe(false);
    });
  });

  describe("scriptInputPath", () => {
    it("should return the correct path", () => {
      expect(scriptInputPath).toBe(
        '"${DWARF_DSYM_FOLDER_PATH}/${DWARF_DSYM_FILE_NAME}/Contents/Resources/DWARF/${TARGET_NAME}"',
      );
    });
  });

  describe("getSwiftSnippet", () => {
    it("should return the correct snippet", () => {
      // -- Arrange --
      const snippet = getSwiftSnippet(snippetOptions());

      // -- Assert --
      expect(snippet).toBe(
        `        SentrySDK.start { options in
            options.dsn = "test-dsn"

            // Adds IP for users.
            // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
            options.sendDefaultPii = true

            // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
            // We recommend adjusting this value in production.
            options.tracesSampleRate = 1.0

            #if !(os(watchOS) || os(tvOS) || os(visionOS))
            // Configure profiling. Visit https://docs.sentry.io/platforms/apple/profiling/ to learn more.
            options.configureProfiling = {
                $0.sessionSampleRate = 1.0 // We recommend adjusting this value in production.
                $0.lifecycle = .trace
            }
            #endif

            // Uncomment the following lines to add more data to your events
            // options.attachScreenshot = true // This adds a screenshot to the error events
            // options.attachViewHierarchy = true // This adds the view hierarchy to the error events
        }
        #if DEBUG
        // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
        SentrySDK.capture(message: "This app uses Sentry! :)")
        #endif
`,
      );
    });

    it("should return the correct snippet with logs enabled", () => {
      // -- Arrange --
      const snippet = getSwiftSnippet(snippetOptions({ enableLogs: true }));

      // -- Assert --
      expect(snippet).toBe(
        `        SentrySDK.start { options in
            options.dsn = "test-dsn"

            // Adds IP for users.
            // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
            options.sendDefaultPii = true

            // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
            // We recommend adjusting this value in production.
            options.tracesSampleRate = 1.0

            #if !(os(watchOS) || os(tvOS) || os(visionOS))
            // Configure profiling. Visit https://docs.sentry.io/platforms/apple/profiling/ to learn more.
            options.configureProfiling = {
                $0.sessionSampleRate = 1.0 // We recommend adjusting this value in production.
                $0.lifecycle = .trace
            }
            #endif

            // Uncomment the following lines to add more data to your events
            // options.attachScreenshot = true // This adds a screenshot to the error events
            // options.attachViewHierarchy = true // This adds the view hierarchy to the error events
            
            // Enable logs to be sent to Sentry
            options.enableLogs = true
        }
        #if DEBUG
        // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
        SentrySDK.capture(message: "This app uses Sentry! :)")
        #endif
`,
      );
    });
  });

  describe("getObjcSnippet", () => {
    it("should return the correct snippet", () => {
      // -- Arrange --
      const snippet = getObjcSnippet(snippetOptions());

      // -- Assert --
      expect(snippet).toBe(
        `    [SentrySDK startWithConfigureOptions:^(SentryOptions * options) {
        options.dsn = @"test-dsn";

        // Adds IP for users.
        // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
        options.sendDefaultPii = YES;

        // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
        // We recommend adjusting this value in production.
        options.tracesSampleRate = @1.0;

        #if !(TARGET_OS_WATCH || TARGET_OS_TV || TARGET_OS_VISION)
        // Configure profiling. Visit https://docs.sentry.io/platforms/apple/profiling/ to learn more.
        options.configureProfiling = ^(SentryProfileOptions *profiling) {
            profiling.sessionSampleRate = 1.0; // We recommend adjusting this value in production.
            profiling.lifecycle = SentryProfileLifecycleTrace;
        };
        #endif

        //Uncomment the following lines to add more data to your events
        //options.attachScreenshot = YES; //This will add a screenshot to the error events
        //options.attachViewHierarchy = YES; //This will add the view hierarchy to the error events
    }];
    #if DEBUG
    // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
    [SentrySDK captureMessage:@"This app uses Sentry!"];
    #endif
`,
      );
    });

    it("should return the correct snippet with logs enabled", () => {
      // -- Arrange --
      const snippet = getObjcSnippet(snippetOptions({ enableLogs: true }));

      // -- Assert --
      expect(snippet).toBe(
        `    [SentrySDK startWithConfigureOptions:^(SentryOptions * options) {
        options.dsn = @"test-dsn";

        // Adds IP for users.
        // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
        options.sendDefaultPii = YES;

        // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
        // We recommend adjusting this value in production.
        options.tracesSampleRate = @1.0;

        #if !(TARGET_OS_WATCH || TARGET_OS_TV || TARGET_OS_VISION)
        // Configure profiling. Visit https://docs.sentry.io/platforms/apple/profiling/ to learn more.
        options.configureProfiling = ^(SentryProfileOptions *profiling) {
            profiling.sessionSampleRate = 1.0; // We recommend adjusting this value in production.
            profiling.lifecycle = SentryProfileLifecycleTrace;
        };
        #endif

        //Uncomment the following lines to add more data to your events
        //options.attachScreenshot = YES; //This will add a screenshot to the error events
        //options.attachViewHierarchy = YES; //This will add the view hierarchy to the error events
        
        // Enable logs to be sent to Sentry
        options.enableLogs = YES;
    }];
    #if DEBUG
    // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
    [SentrySDK captureMessage:@"This app uses Sentry!"];
    #endif
`,
      );
    });
  });

  describe("tracing and profiling answers", () => {
    it("writes tracing without profiling in Swift", () => {
      const snippet = getSwiftSnippet(
        snippetOptions({ enableProfiling: false }),
      );

      expect(snippet).toBe(
        `        SentrySDK.start { options in
            options.dsn = "test-dsn"

            // Adds IP for users.
            // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
            options.sendDefaultPii = true

            // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
            // We recommend adjusting this value in production.
            options.tracesSampleRate = 1.0

            // Uncomment the following lines to add more data to your events
            // options.attachScreenshot = true // This adds a screenshot to the error events
            // options.attachViewHierarchy = true // This adds the view hierarchy to the error events
        }
        #if DEBUG
        // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
        SentrySDK.capture(message: "This app uses Sentry! :)")
        #endif
`,
      );
    });

    it("writes neither tracing nor profiling in Swift", () => {
      const snippet = getSwiftSnippet(
        snippetOptions({ enableTracing: false, enableProfiling: false }),
      );

      expect(snippet).toBe(
        `        SentrySDK.start { options in
            options.dsn = "test-dsn"

            // Adds IP for users.
            // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
            options.sendDefaultPii = true

            // Uncomment the following lines to add more data to your events
            // options.attachScreenshot = true // This adds a screenshot to the error events
            // options.attachViewHierarchy = true // This adds the view hierarchy to the error events
        }
        #if DEBUG
        // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
        SentrySDK.capture(message: "This app uses Sentry! :)")
        #endif
`,
      );
    });

    it("writes tracing without profiling in Objective-C", () => {
      const snippet = getObjcSnippet(
        snippetOptions({ enableProfiling: false }),
      );

      expect(snippet).toBe(
        `    [SentrySDK startWithConfigureOptions:^(SentryOptions * options) {
        options.dsn = @"test-dsn";

        // Adds IP for users.
        // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
        options.sendDefaultPii = YES;

        // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
        // We recommend adjusting this value in production.
        options.tracesSampleRate = @1.0;

        //Uncomment the following lines to add more data to your events
        //options.attachScreenshot = YES; //This will add a screenshot to the error events
        //options.attachViewHierarchy = YES; //This will add the view hierarchy to the error events
    }];
    #if DEBUG
    // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
    [SentrySDK captureMessage:@"This app uses Sentry!"];
    #endif
`,
      );
    });

    it("writes neither tracing nor profiling in Objective-C", () => {
      const snippet = getObjcSnippet(
        snippetOptions({ enableTracing: false, enableProfiling: false }),
      );

      expect(snippet).toBe(
        `    [SentrySDK startWithConfigureOptions:^(SentryOptions * options) {
        options.dsn = @"test-dsn";

        // Adds IP for users.
        // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
        options.sendDefaultPii = YES;

        //Uncomment the following lines to add more data to your events
        //options.attachScreenshot = YES; //This will add a screenshot to the error events
        //options.attachViewHierarchy = YES; //This will add the view hierarchy to the error events
    }];
    #if DEBUG
    // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
    [SentrySDK captureMessage:@"This app uses Sentry!"];
    #endif
`,
      );
    });

    const languages = [
      {
        language: "Swift",
        getSnippet: getSwiftSnippet,
        tracesLine: "options.tracesSampleRate = 1.0",
        profilingIfLine: "#if !(os(watchOS) || os(tvOS) || os(visionOS))",
        replayIfLine: "#if os(iOS) || os(tvOS) || os(visionOS)",
        logsLine: "options.enableLogs = true",
      },
      {
        language: "Objective-C",
        getSnippet: getObjcSnippet,
        tracesLine: "options.tracesSampleRate = @1.0;",
        profilingIfLine:
          "#if !(TARGET_OS_WATCH || TARGET_OS_TV || TARGET_OS_VISION)",
        replayIfLine: "#if TARGET_OS_IOS || TARGET_OS_TV || TARGET_OS_VISION",
        logsLine: "options.enableLogs = YES;",
      },
    ];
    const answers = [
      { enableTracing: true, enableProfiling: true },
      { enableTracing: true, enableProfiling: false },
      { enableTracing: false, enableProfiling: false },
    ];

    for (const {
      language,
      getSnippet,
      tracesLine,
      profilingIfLine,
      replayIfLine,
      logsLine,
    } of languages) {
      for (const { enableTracing, enableProfiling } of answers) {
        for (const enableLogs of [false, true]) {
          for (const enableReplay of [false, true]) {
            it(`${language}: tracing ${enableTracing}, profiling ${enableProfiling}, logs ${enableLogs}, replay ${enableReplay}`, () => {
              const snippet = getSnippet(
                snippetOptions({
                  enableTracing,
                  enableProfiling,
                  enableLogs,
                  enableReplay,
                }),
              );

              expect(snippet.includes(tracesLine)).toBe(enableTracing);
              expect(snippet.includes("tracesSampleRate")).toBe(enableTracing);
              expect(snippet.includes("configureProfiling")).toBe(
                enableProfiling,
              );
              expect(snippet.includes(profilingIfLine)).toBe(enableProfiling);
              expect(snippet.includes("options.sessionReplay.")).toBe(
                enableReplay,
              );
              expect(snippet.includes(replayIfLine)).toBe(enableReplay);
              // The test event is always inside `#if DEBUG`; profiling and
              // Replay each add their own `#if`.
              expect(snippet.split("#endif").length - 1).toBe(
                1 + Number(enableProfiling) + Number(enableReplay),
              );
              expect(snippet.includes(logsLine)).toBe(enableLogs);
              // No blank-line runs where a block is left out.
              expect(snippet).not.toMatch(/\n\s*\n\s*\n/);
            });
          }
        }
      }
    }
  });

  describe("Session Replay answer", () => {
    it("writes Replay after profiling in Swift", () => {
      const snippet = getSwiftSnippet(snippetOptions({ enableReplay: true }));

      expect(snippet).toBe(
        `        SentrySDK.start { options in
            options.dsn = "test-dsn"

            // Adds IP for users.
            // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
            options.sendDefaultPii = true

            // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
            // We recommend adjusting this value in production.
            options.tracesSampleRate = 1.0

            #if !(os(watchOS) || os(tvOS) || os(visionOS))
            // Configure profiling. Visit https://docs.sentry.io/platforms/apple/profiling/ to learn more.
            options.configureProfiling = {
                $0.sessionSampleRate = 1.0 // We recommend adjusting this value in production.
                $0.lifecycle = .trace
            }
            #endif

            #if os(iOS) || os(tvOS) || os(visionOS)
            // Record Session Replays for 10% of sessions and 100% of sessions with an error.
            // Visit https://docs.sentry.io/platforms/apple/guides/ios/session-replay/ to learn more.
            options.sessionReplay.sessionSampleRate = 0.1
            options.sessionReplay.onErrorSampleRate = 1.0
            #endif

            // Uncomment the following lines to add more data to your events
            // options.attachScreenshot = true // This adds a screenshot to the error events
            // options.attachViewHierarchy = true // This adds the view hierarchy to the error events
        }
        #if DEBUG
        // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
        SentrySDK.capture(message: "This app uses Sentry! :)")
        #endif
`,
      );
    });

    it("writes Replay without tracing in Swift", () => {
      const snippet = getSwiftSnippet(
        snippetOptions({
          enableTracing: false,
          enableProfiling: false,
          enableReplay: true,
        }),
      );

      expect(snippet).toBe(
        `        SentrySDK.start { options in
            options.dsn = "test-dsn"

            // Adds IP for users.
            // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
            options.sendDefaultPii = true

            #if os(iOS) || os(tvOS) || os(visionOS)
            // Record Session Replays for 10% of sessions and 100% of sessions with an error.
            // Visit https://docs.sentry.io/platforms/apple/guides/ios/session-replay/ to learn more.
            options.sessionReplay.sessionSampleRate = 0.1
            options.sessionReplay.onErrorSampleRate = 1.0
            #endif

            // Uncomment the following lines to add more data to your events
            // options.attachScreenshot = true // This adds a screenshot to the error events
            // options.attachViewHierarchy = true // This adds the view hierarchy to the error events
        }
        #if DEBUG
        // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
        SentrySDK.capture(message: "This app uses Sentry! :)")
        #endif
`,
      );
    });

    it("writes Replay after profiling in Objective-C", () => {
      const snippet = getObjcSnippet(snippetOptions({ enableReplay: true }));

      expect(snippet).toBe(
        `    [SentrySDK startWithConfigureOptions:^(SentryOptions * options) {
        options.dsn = @"test-dsn";

        // Adds IP for users.
        // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
        options.sendDefaultPii = YES;

        // Set tracesSampleRate to 1.0 to capture 100% of transactions for performance monitoring.
        // We recommend adjusting this value in production.
        options.tracesSampleRate = @1.0;

        #if !(TARGET_OS_WATCH || TARGET_OS_TV || TARGET_OS_VISION)
        // Configure profiling. Visit https://docs.sentry.io/platforms/apple/profiling/ to learn more.
        options.configureProfiling = ^(SentryProfileOptions *profiling) {
            profiling.sessionSampleRate = 1.0; // We recommend adjusting this value in production.
            profiling.lifecycle = SentryProfileLifecycleTrace;
        };
        #endif

        #if TARGET_OS_IOS || TARGET_OS_TV || TARGET_OS_VISION
        // Record Session Replays for 10% of sessions and 100% of sessions with an error.
        // Visit https://docs.sentry.io/platforms/apple/guides/ios/session-replay/ to learn more.
        options.sessionReplay.sessionSampleRate = 0.1;
        options.sessionReplay.onErrorSampleRate = 1.0;
        #endif

        //Uncomment the following lines to add more data to your events
        //options.attachScreenshot = YES; //This will add a screenshot to the error events
        //options.attachViewHierarchy = YES; //This will add the view hierarchy to the error events
    }];
    #if DEBUG
    // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
    [SentrySDK captureMessage:@"This app uses Sentry!"];
    #endif
`,
      );
    });

    it("writes Replay without tracing in Objective-C", () => {
      const snippet = getObjcSnippet(
        snippetOptions({
          enableTracing: false,
          enableProfiling: false,
          enableReplay: true,
        }),
      );

      expect(snippet).toBe(
        `    [SentrySDK startWithConfigureOptions:^(SentryOptions * options) {
        options.dsn = @"test-dsn";

        // Adds IP for users.
        // For more information, visit: https://docs.sentry.io/platforms/apple/data-management/data-collected/
        options.sendDefaultPii = YES;

        #if TARGET_OS_IOS || TARGET_OS_TV || TARGET_OS_VISION
        // Record Session Replays for 10% of sessions and 100% of sessions with an error.
        // Visit https://docs.sentry.io/platforms/apple/guides/ios/session-replay/ to learn more.
        options.sessionReplay.sessionSampleRate = 0.1;
        options.sessionReplay.onErrorSampleRate = 1.0;
        #endif

        //Uncomment the following lines to add more data to your events
        //options.attachScreenshot = YES; //This will add a screenshot to the error events
        //options.attachViewHierarchy = YES; //This will add the view hierarchy to the error events
    }];
    #if DEBUG
    // Sends a test event in Debug builds. Remove these lines after confirming that your Sentry integration is working.
    [SentrySDK captureMessage:@"This app uses Sentry!"];
    #endif
`,
      );
    });
  });

  // sentry-cocoa 9.x only defines `sessionReplay` on iOS, tvOS, and visionOS,
  // so the snippet must compile it out elsewhere, such as in macOS apps.
  describe("Session Replay platform check", () => {
    const variations = [
      {
        language: "Swift",
        getSnippet: getSwiftSnippet,
        ifLine: "#if os(iOS) || os(tvOS) || os(visionOS)",
      },
      {
        language: "Objective-C",
        getSnippet: getObjcSnippet,
        ifLine: "#if TARGET_OS_IOS || TARGET_OS_TV || TARGET_OS_VISION",
      },
    ];

    for (const { language, getSnippet, ifLine } of variations) {
      for (const enableProfiling of [false, true]) {
        it(`wraps the ${language} Replay block (enableProfiling: ${enableProfiling})`, () => {
          // -- Arrange --
          const snippet = getSnippet(
            snippetOptions({
              enableTracing: enableProfiling,
              enableProfiling,
              enableReplay: true,
            }),
          );

          // -- Act --
          const lines = snippet.split("\n");
          const ifIndex = lines.findIndex((line) => line.trim() === ifLine);
          const endifIndex = lines.findIndex(
            (line, index) => index > ifIndex && line.trim() === "#endif",
          );
          const replayIndexes = lines.flatMap((line, index) =>
            line.includes("sessionReplay") ? [index] : [],
          );

          // -- Assert --
          expect(ifIndex).toBeGreaterThan(-1);
          expect(endifIndex).toBeGreaterThan(ifIndex);
          expect(lines[ifIndex + 1]?.trim()).toMatch(
            /^\/\/ Record Session Replays for 10% of sessions/,
          );
          expect(replayIndexes).toHaveLength(2);
          for (const index of replayIndexes) {
            expect(index).toBeGreaterThan(ifIndex);
            expect(index).toBeLessThan(endifIndex);
          }
          // Indented like the options lines, as the profiling check is.
          const indent = (line: string | undefined) =>
            /^ */.exec(line ?? "")?.[0];
          for (const index of [ifIndex, endifIndex]) {
            expect(indent(lines[index])).toBe(indent(lines[replayIndexes[0]!]));
          }
        });
      }
    }
  });

  // sentry-cocoa only defines `configureProfiling` outside watchOS, tvOS, and
  // visionOS, so the snippet must compile it out there.
  describe("profiling platform check", () => {
    const variations = [
      {
        language: "Swift",
        getSnippet: getSwiftSnippet,
        ifLine: "#if !(os(watchOS) || os(tvOS) || os(visionOS))",
      },
      {
        language: "Objective-C",
        getSnippet: getObjcSnippet,
        ifLine: "#if !(TARGET_OS_WATCH || TARGET_OS_TV || TARGET_OS_VISION)",
      },
    ];

    for (const { language, getSnippet, ifLine } of variations) {
      for (const enableLogs of [false, true]) {
        it(`wraps the ${language} profiling block (enableLogs: ${enableLogs})`, () => {
          // -- Arrange --
          const snippet = getSnippet(snippetOptions({ enableLogs }));

          // -- Act --
          const lines = snippet.split("\n").map((line) => line.trim());
          const ifIndex = lines.indexOf(ifLine);
          const endifIndex = lines.indexOf("#endif");
          const profilingIndexes = lines.flatMap((line, index) =>
            line.toLowerCase().includes("profiling") ? [index] : [],
          );

          // -- Assert --
          expect(ifIndex).toBeGreaterThan(-1);
          expect(endifIndex).toBeGreaterThan(ifIndex);
          expect(lines[ifIndex + 1]).toMatch(/^\/\/ Configure profiling\./);
          expect(profilingIndexes.length).toBeGreaterThan(0);
          for (const index of profilingIndexes) {
            expect(index).toBeGreaterThan(ifIndex);
            expect(index).toBeLessThan(endifIndex);
          }
        });
      }
    }
  });

  // sentry-cocoa 9.x has no `options.experimental.enableLogs` and no
  // `SentryProfilingLifecycle*` identifiers; the app fails to compile with them.
  describe.each([
    { language: "Swift", getSnippet: getSwiftSnippet },
    { language: "Objective-C", getSnippet: getObjcSnippet },
  ])("$language snippet APIs", ({ getSnippet }) => {
    it.each([true, false])(
      "uses only sentry-cocoa 9.x APIs (enableLogs: %s)",
      (enableLogs) => {
        const snippet = getSnippet(snippetOptions({ enableLogs }));

        expect(snippet).not.toContain("options.experimental.");
        expect(snippet).not.toContain("SentryProfilingLifecycle");
      },
    );
  });

  // Release builds of the shipped app must not send the test event on every launch.
  describe.each([
    { language: "Swift", getSnippet: getSwiftSnippet },
    { language: "Objective-C", getSnippet: getObjcSnippet },
  ])("$language test event", ({ getSnippet }) => {
    it.each([true, false])(
      "is sent only in Debug builds (enableLogs: %s)",
      (enableLogs) => {
        const lines = getSnippet(snippetOptions({ enableLogs })).split("\n");
        const captureLine = lines.findIndex((line) =>
          line.includes("This app uses Sentry!"),
        );
        const ifLine = lines.findLastIndex(
          (line, index) => index < captureLine && line.trim() === "#if DEBUG",
        );
        const endifLine = lines.findIndex(
          (line, index) => index > captureLine && line.trim() === "#endif",
        );

        expect(captureLine).toBeGreaterThan(-1);
        expect(ifLine).toBeGreaterThan(-1);
        expect(endifLine).toBeGreaterThan(-1);
        expect(
          lines
            .slice(ifLine + 1, endifLine)
            .some((line) => line.trim().startsWith("#")),
        ).toBe(false);

        const indent = (line: string | undefined) =>
          /^ */.exec(line ?? "")?.[0];
        expect(indent(lines[ifLine])).toBe(indent(lines[captureLine]));
        expect(indent(lines[endifLine])).toBe(indent(lines[captureLine]));
      },
    );
  });

  describe("getFastlaneSnippet", () => {
    it("should return the correct snippet", () => {
      // -- Arrange --
      const snippet = getFastlaneSnippet("test-org", "test-project");

      // -- Assert --
      expect(snippet).toBe(
        `    sentry_debug_files_upload(
      org_slug: 'test-org',
      project_slug: 'test-project',
      include_sources: true
    )`,
      );
    });
  });
});
