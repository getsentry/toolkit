/**
 * Code and config snippets the Flutter wizard writes or shows.
 */

import { makeCodeSnippet } from "../utils/clack/index.js";
import {
  DEFAULT_REPLAY_SAMPLE_RATES,
  getOnErrorOnlyComment,
  type ReplaySampleRates,
} from "../utils/replay-sample-rates.js";

export const sentryImport = `import 'package:sentry_flutter/sentry_flutter.dart';\n`;
/** Makes `kDebugMode`, which the sample error checks, visible in `main.dart`. */
export const foundationImport = `import 'package:flutter/foundation.dart';\n`;
/** Where `flutter build` writes the Dart obfuscation map the plugin uploads. */
export const dartSymbolMapPath = "build/app/obfuscation.map.json";

/** `value` as a Dart `double` literal, such as `1.0` for 1. */
export function dartDouble(value: number): string {
  return Number.isInteger(value) ? `${value}.0` : `${value}`;
}

/**
 * The `sentry:` block of `pubspec.yaml` that configures `sentry_dart_plugin`.
 * Source maps only exist for Flutter web, so `uploadSourceMaps` is set only
 * when the project has a `web/` folder.
 */
export function pubspecOptions(
  project: string,
  org: string,
  { uploadSourceMaps }: { uploadSourceMaps: boolean },
): string {
  const sourceMaps = uploadSourceMaps ? "  upload_source_maps: true\n" : "";
  return `sentry:
  upload_debug_symbols: true
${sourceMaps}  # Written by \`flutter build --obfuscate\` with
  # --extra-gen-snapshot-options=--save-obfuscation-map=${dartSymbolMapPath}
  dart_symbol_map_path: ${dartSymbolMapPath}
  # Keeps the upload from failing when the previous release's commit is not
  # in the local git history, such as in a shallow CI clone.
  ignore_missing: true
  project: ${project}
  org: ${org}
`;
}

export function sentryProperties(authToken: string): string {
  return `auth_token=${authToken}`;
}

export function initSnippet(
  dsn: string,
  selectedFeaturesMap: {
    tracing: boolean;
    replay: boolean;
  },
  runApp: string,
  replaySampleRates: ReplaySampleRates = DEFAULT_REPLAY_SAMPLE_RATES,
): string {
  let snippet = `await SentryFlutter.init(
    (options) {
      options.dsn = '${dsn}';
      // Adds request headers and IP for users, for more info visit:
      // https://docs.sentry.io/platforms/dart/guides/flutter/data-management/data-collected/
      options.sendDefaultPii = true;`;

  if (selectedFeaturesMap.tracing) {
    snippet += `
      // Set tracesSampleRate to 1.0 to capture 100% of traces.
      // We recommend adjusting this value in production.
      options.tracesSampleRate = 1.0;`;
  }

  if (selectedFeaturesMap.replay) {
    snippet += `
      // Configure Session Replay${
        replaySampleRates.sessionSampleRate === 0
          ? `\n${getOnErrorOnlyComment("      ")}`
          : ""
      }
      options.replay.sessionSampleRate = ${dartDouble(replaySampleRates.sessionSampleRate)};
      options.replay.onErrorSampleRate = ${dartDouble(replaySampleRates.onErrorSampleRate)};`;
  }

  snippet += `
    },
    appRunner: () => runApp(SentryWidget(child: ${runApp})),
  );
  if (kDebugMode) {
    // Sends a sample error in debug builds. Remove these lines after confirming that your Sentry integration is working.
    await Sentry.captureException(StateError('This is a sample exception.'));
  }`;

  return snippet;
}

export function pubspecSnippetColored(
  sentryVersion: string,
  pluginVersion: string,
  project: string,
  org: string,
  options: { uploadSourceMaps: boolean },
): string {
  const snippet = `dependencies:
  sentry_flutter: ${sentryVersion}

dev_dependencies:
  sentry_dart_plugin: ${pluginVersion}
  
${pubspecOptions(project, org, options)}`;

  return makeCodeSnippet(true, (_unchanged, plus, _minus) => {
    return plus(snippet);
  });
}

export function initSnippetColored(dsn: string): string {
  const snippet = `import 'package:sentry_flutter/sentry_flutter.dart';

Future<void> main() async {
  await SentryFlutter.init(
    (options) {
      options.dsn = '${dsn}';
      // Adds request headers and IP for users, for more info visit:
      // https://docs.sentry.io/platforms/dart/guides/flutter/data-management/data-collected/
      options.sendDefaultPii = true;
      
      // Set tracesSampleRate to 1.0 to capture 100% of traces.
      // We recommend adjusting this value in production.
      options.tracesSampleRate = 1.0;
    },
    appRunner: () => runApp(SentryWidget(child: YourApp())),
  );
}`;
  return makeCodeSnippet(true, (_unchanged, plus, _minus) => {
    return plus(snippet);
  });
}
