/**
 * What `sentry_flutter` 10 needs from a project: Flutter 3.44 and Dart 3.12
 * (getsentry/sentry-dart#3784), and Android `minSdk` 24. The wizard reads the
 * Flutter SDK that will run `flutter pub get` and falls back to 9.x below it,
 * so `pub get` resolves. Flutter's own `flutter.minSdkVersion` is 24 on every
 * Flutter that 10.x supports, so only an app that sets a lower number is
 * warned.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import chalk from "chalk";
import { coerce, lt } from "semver";
import { execute } from "../utils/bash.js";
import { clack } from "../utils/clack/prompts.js";
import { debug } from "../utils/debug.js";
import { safeMinVersion } from "../utils/semver.js";

/** The oldest Flutter that `sentry_flutter` 10 supports. */
const SENTRY_FLUTTER_10_MIN_FLUTTER = "3.44.0";
/** The oldest Dart that `sentry_flutter` 10 supports. */
const SENTRY_FLUTTER_10_MIN_DART = "3.12.0";
/**
 * The Android `minSdk` that `sentry_flutter` 10.4.0 and later require. 10.0.0
 * raised it to 26 (getsentry/sentry-dart#4049), and 10.4.0 lowered it back to
 * 24 to match Flutter's default (getsentry/sentry-dart#4150). The wizard
 * writes the latest 10.x, so 24 is what applies.
 */
const SENTRY_FLUTTER_10_MIN_ANDROID_SDK = 24;

/**
 * The `sentry_flutter` 9.x the wizard adds for an older Flutter SDK, written
 * as `^9.30.2`. pub resolves a caret range to the newest 9.x, so a later 9.x
 * patch is picked up without a lookup; this is the floor that the wizard's
 * `main.dart` snippet was checked against. 9.30.2 needs Flutter 3.24 and
 * Dart 3.5.
 */
const SENTRY_FLUTTER_9_VERSION = "9.30.2";

/** The Flutter and Dart versions of a project, and where they came from. */
type FlutterSdkVersions = {
  /** `flutter --version --machine`, or the `environment:` of `pubspec.yaml`. */
  source: "flutter" | "pubspec";
  flutter: string | undefined;
  dart: string | undefined;
};

/**
 * The `frameworkVersion` and `dartSdkVersion` of `flutter --version
 * --machine`, or `undefined` when the output has no JSON with either.
 * A source checkout with no tag reports `0.0.0-unknown`, which isn't a
 * version.
 */
export function parseFlutterVersionOutput(
  stdout: string,
): Omit<FlutterSdkVersions, "source"> | undefined {
  // The first run of a fresh SDK can print a banner before the JSON.
  const json = stdout.slice(stdout.indexOf("{"), stdout.lastIndexOf("}") + 1);
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch (error) {
    debug("Could not parse `flutter --version --machine`.", error);
    return undefined;
  }
  if (typeof data !== "object" || data === null) {
    return undefined;
  }
  const { frameworkVersion, dartSdkVersion } = data as Record<string, unknown>;
  const flutter = knownVersion(frameworkVersion);
  const dart = knownVersion(dartSdkVersion);
  return flutter || dart ? { flutter, dart } : undefined;
}

function knownVersion(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  // Beta Dart versions read like `3.12.0 (build 3.12.0-1.0.beta)`.
  const version = coerce(value)?.version;
  return version && version !== "0.0.0" ? version : undefined;
}

/**
 * The lowest Flutter and Dart versions that the `environment:` of
 * `pubspec.yaml` allows, such as `3.5.0` for `sdk: ^3.5.0`, or `undefined`
 * when it has neither.
 */
export function parsePubspecEnvironment(
  pubspec: string,
): Omit<FlutterSdkVersions, "source"> | undefined {
  const block = /^environment:[^\n]*\n((?:[ \t]+[^\n]*\n?|[ \t]*\n)*)/m.exec(
    pubspec,
  )?.[1];
  if (!block) {
    return undefined;
  }
  const constraint = (key: string): string | undefined => {
    const value = new RegExp(`^[ \\t]+${key}:[ \\t]*([^#\\n]+)`, "m")
      .exec(block)?.[1]
      ?.trim()
      .replace(/^(["'])(.*)\1$/, "$2");
    return value ? safeMinVersion(value)?.version : undefined;
  };
  const flutter = constraint("flutter");
  const dart = constraint("sdk");
  return flutter || dart ? { flutter, dart } : undefined;
}

/**
 * The Flutter and Dart versions that `flutter pub get` will run with: from
 * `flutter --version --machine`, or, when `flutter` can't be run, the lowest
 * versions that `pubspec.yaml`'s `environment:` allows. `undefined` when
 * neither says.
 */
async function detectFlutterSdkVersions(
  pubspec: string,
): Promise<FlutterSdkVersions | undefined> {
  try {
    const versions = parseFlutterVersionOutput(
      await execute("flutter --version --machine"),
    );
    if (versions) {
      return { source: "flutter", ...versions };
    }
  } catch (error) {
    debug("Could not run `flutter --version --machine`.", error);
  }
  const versions = parsePubspecEnvironment(pubspec);
  return versions ? { source: "pubspec", ...versions } : undefined;
}

/**
 * Whether `versions` are too old for `sentry_flutter` 10. A version that is
 * missing doesn't count against it.
 */
function isBelowSentryFlutter10(versions: FlutterSdkVersions): boolean {
  return (
    (versions.flutter !== undefined &&
      lt(versions.flutter, SENTRY_FLUTTER_10_MIN_FLUTTER)) ||
    (versions.dart !== undefined &&
      lt(versions.dart, SENTRY_FLUTTER_10_MIN_DART))
  );
}

/** The `minSdk` an Android app's `build.gradle(.kts)` sets. */
type AndroidMinSdk = {
  /** The build file, relative to the project. */
  file: string;
  /** The line that sets it, trimmed, and its value, such as `21` or `flutter.minSdkVersion`. */
  setting?: { line: string; value: string };
};

/**
 * The `minSdk` of the Android app in `projectDir`, read from
 * `android/app/build.gradle.kts` or `android/app/build.gradle`, or
 * `undefined` when the project has no Android app.
 */
function readAndroidMinSdk(projectDir: string): AndroidMinSdk | undefined {
  const file = ["build.gradle.kts", "build.gradle"]
    .map((name) => path.join("android", "app", name))
    .find((candidate) => existsSync(path.join(projectDir, candidate)));
  if (!file) {
    return undefined;
  }
  let content: string;
  try {
    content = readFileSync(path.join(projectDir, file), "utf8");
  } catch (error) {
    debug(`Could not read ${file}.`, error);
    return { file };
  }
  // `minSdk = 21`, `minSdkVersion 21`, `minSdkVersion(21)` or
  // `minSdk = flutter.minSdkVersion`.
  const match =
    /^[ \t]*minSdk(?:Version)?\b[ \t]*(?:=|\(|[ \t])[ \t]*([\w.]+)\)?/m.exec(
      content,
    );
  return match?.[1]
    ? { file, setting: { line: match[0].trim(), value: match[1] } }
    : { file };
}

/**
 * The `sentry_flutter` version to add to `pubspec.yaml`: `^9.30.2` when the
 * project's Flutter SDK is too old for 10.x, otherwise `latestVersionOrAny`,
 * the registry's `^<latest>` or `any`. Explains a 9.x pick, warns about an
 * Android `minSdk` below 24 for 10.x, and notes the requirements when the
 * Flutter version can't be determined.
 */
export async function chooseSentryFlutterVersion({
  projectDir,
  pubspec,
  latestVersionOrAny,
}: {
  projectDir: string;
  pubspec: string;
  latestVersionOrAny: string;
}): Promise<string> {
  const versions = await detectFlutterSdkVersions(pubspec);
  const requirements = `Flutter ${shortVersion(SENTRY_FLUTTER_10_MIN_FLUTTER)} and Dart ${shortVersion(SENTRY_FLUTTER_10_MIN_DART)} or newer`;

  if (!versions) {
    clack.log.info(
      `Could not determine your Flutter version. ${chalk.bold(
        "sentry_flutter",
      )} 10 requires ${requirements}, and an Android ${chalk.cyan(
        "minSdk",
      )} of ${SENTRY_FLUTTER_10_MIN_ANDROID_SDK} or higher. On an older Flutter, use ${chalk.cyan(
        `sentry_flutter: ^${SENTRY_FLUTTER_9_VERSION}`,
      )} instead.`,
    );
    return latestVersionOrAny;
  }

  if (isBelowSentryFlutter10(versions)) {
    clack.log.warn(
      `${chalk.bold(
        "sentry_flutter",
      )} 10 requires ${requirements}, but ${describeVersions(
        versions,
      )}. Adding ${chalk.cyan(
        `sentry_flutter: ^${SENTRY_FLUTTER_9_VERSION}`,
      )} instead, the newest version that supports it. Upgrade Flutter to use ${chalk.bold(
        "sentry_flutter",
      )} 10.`,
    );
    return `^${SENTRY_FLUTTER_9_VERSION}`;
  }

  warnAboutAndroidMinSdk(projectDir);
  return latestVersionOrAny;
}

/** `3.44` for `3.44.0`. */
function shortVersion(version: string): string {
  return version.replace(/\.0$/, "");
}

function describeVersions({ source, flutter, dart }: FlutterSdkVersions) {
  if (source === "flutter") {
    return flutter
      ? `your Flutter is ${flutter}${dart ? ` (Dart ${dart})` : ""}`
      : `your Dart is ${dart}`;
  }
  const sdks = [flutter && `Flutter ${flutter}`, dart && `Dart ${dart}`];
  return `${chalk.cyan("pubspec.yaml")} allows ${sdks.filter(Boolean).join(" and ")}`;
}

/**
 * Warn when the Android app sets a `minSdk` below what `sentry_flutter` 10
 * requires, and note the requirement when the wizard can't read it. Flutter's
 * default, `flutter.minSdkVersion`, is 24 on Flutter 3.44 and later, so it
 * needs nothing. The build file stays as it is.
 */
function warnAboutAndroidMinSdk(projectDir: string): void {
  const minSdk = readAndroidMinSdk(projectDir);
  if (!minSdk) {
    return;
  }
  const required = SENTRY_FLUTTER_10_MIN_ANDROID_SDK;
  const { file, setting } = minSdk;
  const numeric = setting && /^\d+$/.test(setting.value);

  if (
    setting?.value === "flutter.minSdkVersion" ||
    (numeric && Number(setting.value) >= required)
  ) {
    return;
  }
  if (numeric) {
    const fix = setting.line.replace(setting.value, String(required));
    clack.log.warn(
      `${chalk.bold(
        "sentry_flutter",
      )} 10 requires an Android ${chalk.cyan("minSdk")} of ${required} or higher, but ${chalk.cyan(
        file,
      )} sets ${chalk.cyan(setting.line)}, so the Android build will fail. Raise it in ${chalk.cyan(
        "defaultConfig",
      )}: ${chalk.cyan(fix)}`,
    );
    return;
  }
  clack.log.info(
    `${chalk.bold("sentry_flutter")} 10 requires an Android ${chalk.cyan(
      "minSdk",
    )} of ${required} or higher. Make sure the ${chalk.cyan(
      "minSdk",
    )} in ${chalk.cyan(file)} is ${required} or higher.`,
  );
}
