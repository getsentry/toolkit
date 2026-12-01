/**
 * Pick and run a setup wizard for `sentry wizard`.
 *
 * Each integration's flow lives in its own directory and loads with a
 * dynamic `import()`, so a run loads only the flow it needs (and its heavy
 * dependencies, such as magicast).
 */

import { fstatSync } from "node:fs";
import { isatty } from "node:tty";
import { sentry } from "../app-identity.js";
import { CliError, ValidationError } from "../errors.js";
import type { AppleSnapshotsWizardOptions } from "./apple/options.js";
import { abortIfCancelled } from "./utils/clack/index.js";
import { debug } from "./utils/debug.js";
import { clack } from "./utils/clack/prompts.js";
import type { WizardOptions } from "./utils/types.js";
import { CLI_VERSION } from "../constants.js";

/**
 * The integrations `sentry wizard` accepts, in the order the picker lists
 * them. The ids are the ones `@sentry/wizard -i` took.
 */
export const WIZARD_INTEGRATIONS = [
  { id: "reactNative", label: "React Native" },
  { id: "flutter", label: "Flutter" },
  { id: "ios", label: "iOS" },
  { id: "appleSnapshots", label: "Apple Snapshots" },
  { id: "angular", label: "Angular" },
  { id: "android", label: "Android" },
  { id: "nextjs", label: "Next.js" },
  { id: "nuxt", label: "Nuxt" },
  { id: "remix", label: "Remix" },
  { id: "reactRouter", label: "React Router" },
  { id: "sveltekit", label: "SvelteKit" },
  { id: "cloudflare", label: "Cloudflare" },
  { id: "sourcemaps", label: "Configure Source Maps Upload" },
] as const;

/** An integration id `sentry wizard` accepts. */
export type WizardIntegration = (typeof WIZARD_INTEGRATIONS)[number]["id"];

/**
 * Every integration id `sentry wizard` accepts. The Cordova and Electron
 * wizards of `@sentry/wizard` were retired; their setup guides are in the
 * Sentry docs.
 */
export const INTEGRATION_IDS: readonly WizardIntegration[] =
  WIZARD_INTEGRATIONS.map((integration) => integration.id);

/** `--app-target` and `--hosted-test-target`, which only Apple Snapshots reads. */
type AppleSnapshotsTargets = Pick<
  AppleSnapshotsWizardOptions,
  "appTarget" | "hostedTestTarget"
>;

/** Runs the wizard of one integration. */
type WizardRunner = (
  options: WizardOptions,
  appleSnapshotsTargets: AppleSnapshotsTargets,
) => Promise<void>;

/**
 * The flow of each integration. Integrations without one are still being
 * moved over from sentry-wizard.
 */
const WIZARD_RUNNERS: Partial<Record<WizardIntegration, WizardRunner>> = {
  angular: async (options) => {
    const { runAngularWizard } = await import("./angular/angular-wizard.js");
    await runAngularWizard(options);
  },
  nextjs: async (options) => {
    const { runNextjsWizard } = await import("./nextjs/nextjs-wizard.js");
    await runNextjsWizard(options);
  },
  nuxt: async (options) => {
    const { runNuxtWizard } = await import("./nuxt/nuxt-wizard.js");
    await runNuxtWizard(options);
  },
  cloudflare: async (options) => {
    const { runCloudflareWizard } =
      await import("./cloudflare/cloudflare-wizard.js");
    await runCloudflareWizard(options);
  },
  sourcemaps: async (options) => {
    const { runSourcemapsWizard } =
      await import("./sourcemaps/sourcemaps-wizard.js");
    await runSourcemapsWizard(options);
  },
  remix: async (options) => {
    const { runRemixWizard } = await import("./remix/remix-wizard.js");
    await runRemixWizard(options);
  },
  reactRouter: async (options) => {
    const { runReactRouterWizard } =
      await import("./react-router/react-router-wizard.js");
    await runReactRouterWizard(options);
  },
  sveltekit: async (options) => {
    const { runSvelteKitWizard } =
      await import("./sveltekit/sveltekit-wizard.js");
    await runSvelteKitWizard(options);
  },
  android: async (options) => {
    const { runAndroidWizard } = await import("./android/android-wizard.js");
    await runAndroidWizard(options);
  },
  flutter: async (options) => {
    const { runFlutterWizard } = await import("./flutter/flutter-wizard.js");
    await runFlutterWizard(options);
  },
  ios: async (options) => {
    const { runAppleWizard } = await import("./apple/apple-wizard.js");
    await runAppleWizard(options);
  },
  appleSnapshots: async (options, appleSnapshotsTargets) => {
    const { runAppleSnapshotsWizard } =
      await import("./apple/snapshots/apple-snapshots-wizard.js");
    // Without a terminal to prompt on, pick the only target or fail with
    // the choices, as the CLI does for auto-login (`isatty(0)`).
    await runAppleSnapshotsWizard({
      ...options,
      ...appleSnapshotsTargets,
      nonInteractive: !isatty(0),
    });
  },
  reactNative: async (options) => {
    const { runReactNativeWizard } =
      await import("./react-native/react-native-wizard.js");
    await runReactNativeWizard(options);
  },
};

/** Whether `integration` has a flow in this version. */
export function hasWizardRunner(integration: WizardIntegration): boolean {
  return integration in WIZARD_RUNNERS;
}

/** What `sentry wizard` passes to {@link runWizard}. */
export type RunWizardArgs = {
  /** The integration to set up; prompts for one when unset. */
  integration?: WizardIntegration | undefined;
  /** The options every wizard flow takes. */
  wizardOptions: WizardOptions;
  /** The Xcode targets Apple Snapshots uses instead of picking them. */
  appleSnapshotsTargets?: AppleSnapshotsTargets | undefined;
};

/**
 * Run the wizard of `args.integration`, after asking for one when it is
 * unset.
 *
 * @throws {ValidationError} For an integration that has no flow in this
 *   version yet
 * @throws {CliError} When stdin can't answer the wizard's questions, before
 *   anything changes
 */
export async function runWizard(args: RunWizardArgs): Promise<void> {
  // Apple Snapshots has a mode without a terminal (`nonInteractive`).
  if (args.integration !== "appleSnapshots" && !stdinCanAnswer()) {
    throw new CliError(
      `${sentry`wizard`} asks questions, but its input is empty (no terminal). Run it in an interactive terminal, or run ${sentry`init`} to have a coding agent set up Sentry.`,
    );
  }

  const integration = args.integration ?? (await askForIntegration());

  const runner = WIZARD_RUNNERS[integration];
  if (!runner) {
    throw new ValidationError(
      `The ${integration} wizard is not available in this version yet.`,
      "integration",
    );
  }
  await runner(args.wizardOptions, args.appleSnapshotsTargets ?? {});
}

/**
 * Whether stdin can deliver answers: false when it is `/dev/null` (a character
 * device that isn't a terminal) or closed. A pipe or a file may hold answers;
 * if it ends before a question, the prompt stops the wizard instead (see
 * `failWhenInputEnds` in `utils/clack/prompts.ts`).
 */
function stdinCanAnswer(): boolean {
  if (isatty(0)) {
    return true;
  }
  try {
    return !fstatSync(0).isCharacterDevice();
  } catch (error) {
    // EBADF: stdin is closed.
    debug("Could not inspect stdin:", error);
    return false;
  }
}

/** Ask which integration to set up, out of the ones that have a flow. */
async function askForIntegration(): Promise<WizardIntegration> {
  clack.intro(`Sentry Wizard ${CLI_VERSION}`);
  const integration = await abortIfCancelled(
    clack.select<WizardIntegration>({
      message: "What do you want to set up?",
      options: WIZARD_INTEGRATIONS.filter(({ id }) => hasWizardRunner(id)).map(
        ({ id, label }) => ({ value: id, label }),
      ),
    }),
  );
  clack.outro(`Starting ${integration} setup`);
  return integration;
}
