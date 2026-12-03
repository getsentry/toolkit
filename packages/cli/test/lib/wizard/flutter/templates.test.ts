import { describe, expect, it, vi } from "vitest";
import {
  pubspecOptions,
  sentryProperties,
  initSnippet,
  initSnippetColored,
} from "../../../../src/lib/wizard/flutter/templates.js";

vi.mock("../../../../src/lib/wizard/utils/clack/mcp-config.js", () => ({
  offerProjectScopedMcpConfig: vi.fn().mockResolvedValue(undefined),
}));

describe("Flutter code templates", () => {
  describe("pubspec", () => {
    it("generates pubspec with project and org", () => {
      const template = pubspecOptions("fixture-project", "fixture-org", {
        uploadSourceMaps: false,
      });
      expect(template).toMatchInlineSnapshot(`
        "sentry:
          upload_debug_symbols: true
          # Written by \`flutter build --obfuscate\` with
          # --extra-gen-snapshot-options=--save-obfuscation-map=build/app/obfuscation.map.json
          dart_symbol_map_path: build/app/obfuscation.map.json
          # Keeps the upload from failing when the previous release's commit is not
          # in the local git history, such as in a shallow CI clone.
          ignore_missing: true
          project: fixture-project
          org: fixture-org
        "
      `);
    });

    it("uploads source maps only for a project with web support", () => {
      expect(
        pubspecOptions("fixture-project", "fixture-org", {
          uploadSourceMaps: true,
        }),
      ).toMatch(/^ {2}upload_source_maps: true$/m);
      expect(
        pubspecOptions("fixture-project", "fixture-org", {
          uploadSourceMaps: false,
        }),
      ).not.toContain("upload_source_maps");
    });
  });
  describe("sentry.properties", () => {
    it("generates sentry.properties with token", () => {
      const template = sentryProperties("fixture-token");
      expect(template).toMatchInlineSnapshot(`"auth_token=fixture-token"`);
    });
  });
  describe("init", () => {
    it("generates Sentry config with tracing and replay enabled", () => {
      const template = initSnippet(
        "my-dsn",
        {
          tracing: true,
          replay: true,
        },
        "const MyApp()",
      );
      expect(template).toMatchInlineSnapshot(`
        "await SentryFlutter.init(
            (options) {
              options.dsn = 'my-dsn';
              // Adds request headers and IP for users, for more info visit:
              // https://docs.sentry.io/platforms/dart/guides/flutter/data-management/data-collected/
              options.sendDefaultPii = true;
              // Set tracesSampleRate to 1.0 to capture 100% of transactions for tracing.
              // We recommend adjusting this value in production.
              options.tracesSampleRate = 1.0;
              // Configure Session Replay
              options.replay.sessionSampleRate = 0.1;
              options.replay.onErrorSampleRate = 1.0;
            },
            appRunner: () => runApp(SentryWidget(child: const MyApp())),
          );
          if (kDebugMode) {
            // Sends a sample error in debug builds. Remove these lines after confirming that your Sentry integration is working.
            await Sentry.captureException(StateError('This is a sample exception.'));
          }"
      `);
    });

    it("generates Sentry config with replay disabled", () => {
      const template = initSnippet(
        "my-dsn",
        {
          tracing: true,
          replay: false,
        },
        "const MyApp()",
      );
      expect(template).toMatchInlineSnapshot(`
        "await SentryFlutter.init(
            (options) {
              options.dsn = 'my-dsn';
              // Adds request headers and IP for users, for more info visit:
              // https://docs.sentry.io/platforms/dart/guides/flutter/data-management/data-collected/
              options.sendDefaultPii = true;
              // Set tracesSampleRate to 1.0 to capture 100% of transactions for tracing.
              // We recommend adjusting this value in production.
              options.tracesSampleRate = 1.0;
            },
            appRunner: () => runApp(SentryWidget(child: const MyApp())),
          );
          if (kDebugMode) {
            // Sends a sample error in debug builds. Remove these lines after confirming that your Sentry integration is working.
            await Sentry.captureException(StateError('This is a sample exception.'));
          }"
      `);
    });

    it("generates Sentry config with tracing and replay disabled", () => {
      const template = initSnippet(
        "my-dsn",
        {
          tracing: false,
          replay: false,
        },
        "const MyApp()",
      );
      expect(template).toMatchInlineSnapshot(`
        "await SentryFlutter.init(
            (options) {
              options.dsn = 'my-dsn';
              // Adds request headers and IP for users, for more info visit:
              // https://docs.sentry.io/platforms/dart/guides/flutter/data-management/data-collected/
              options.sendDefaultPii = true;
            },
            appRunner: () => runApp(SentryWidget(child: const MyApp())),
          );
          if (kDebugMode) {
            // Sends a sample error in debug builds. Remove these lines after confirming that your Sentry integration is working.
            await Sentry.captureException(StateError('This is a sample exception.'));
          }"
      `);
    });
  });

  it("ends the copy-paste init statement with a semicolon", () => {
    expect(initSnippetColored("dsn")).toContain(
      "appRunner: () => runApp(SentryWidget(child: YourApp())),\n  );\n}",
    );
  });
});
