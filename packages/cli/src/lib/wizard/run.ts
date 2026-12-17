/**
 * Pick and run a setup wizard for `sentry wizard`.
 *
 * Each integration's flow lives in its own directory and loads with a
 * dynamic `import()`, so a run loads only the flow it needs (and its heavy
 * dependencies, such as magicast).
 */

import { isatty } from "node:tty";
import { ValidationError, WizardExitError } from "../errors.js";
import type { AppleSnapshotsWizardOptions } from "./apple/options.js";
import { abortIfCancelled } from "./utils/clack/index.js";
import { clack } from "./utils/clack/prompts.js";
import type { WizardOptions } from "./utils/types.js";
import { CLI_VERSION } from "../constants.js";

/**
 * The integrations `sentry wizard` accepts, in the order the picker lists
 * them. The ids are kebab-case, like the CLI's commands; any other spelling
 * of one, such as `@sentry/wizard -i`'s `reactNative`, resolves through
 * {@link resolveIntegrationId}. `platforms` are the Sentry platform IDs each
 * one sets up, which `sentry platform list` shows and for which `project
 * create` offers the wizard. The first is the platform the wizard creates
 * new projects with.
 */
export const WIZARD_INTEGRATIONS = [
  {
    id: "react-native",
    label: "React Native",
    platforms: ["react-native", "expo"],
  },
  { id: "flutter", label: "Flutter", platforms: ["flutter"] },
  { id: "ios", label: "iOS", platforms: ["apple-ios"] },
  { id: "apple-snapshots", label: "Apple Snapshots", platforms: [] },
  { id: "angular", label: "Angular", platforms: ["javascript-angular"] },
  { id: "android", label: "Android", platforms: ["android"] },
  { id: "nextjs", label: "Next.js", platforms: ["javascript-nextjs"] },
  { id: "nuxt", label: "Nuxt", platforms: ["javascript-nuxt"] },
  { id: "remix", label: "Remix", platforms: ["javascript-remix"] },
  {
    id: "react-router",
    label: "React Router",
    platforms: ["javascript-react-router"],
  },
  { id: "sveltekit", label: "SvelteKit", platforms: ["javascript-sveltekit"] },
  {
    id: "cloudflare",
    label: "Cloudflare",
    platforms: ["node-cloudflare-workers", "node-cloudflare-pages"],
  },
  { id: "sourcemaps", label: "Configure Source Maps Upload", platforms: [] },
] as const;

/** An integration id `sentry wizard` accepts. */
export type WizardIntegration = (typeof WIZARD_INTEGRATIONS)[number]["id"];

/** Sentry platform identifiers of the wizards, used for new projects. */
export type WizardPlatform =
  (typeof WIZARD_INTEGRATIONS)[number]["platforms"] extends infer Platforms
    ? Platforms extends readonly [infer First, ...unknown[]]
      ? First
      : never
    : never;

/**
 * Every integration id `sentry wizard` accepts. The Cordova and Electron
 * wizards of `@sentry/wizard` were retired; their setup guides are in the
 * Sentry docs.
 */
export const INTEGRATION_IDS: readonly WizardIntegration[] =
  WIZARD_INTEGRATIONS.map((integration) => integration.id);

/** `value` without case or `-`/`_`/`.` separators, so spellings of one id match. */
function integrationKey(value: string): string {
  return value.toLowerCase().replace(/[-_.]/g, "");
}

const INTEGRATIONS_BY_KEY: ReadonlyMap<string, WizardIntegration> = new Map(
  INTEGRATION_IDS.map((id) => [integrationKey(id), id]),
);

/**
 * The integration id that `value` spells, in any case and with or without
 * `-`/`_`/`.` separators: `react-native`, `reactNative`, `react_native` and
 * `ReactNative` all resolve to `react-native`, and `next.js` and `NextJS`
 * to `nextjs`.
 *
 * @returns The id, or `undefined` when `value` spells none
 */
export function resolveIntegrationId(
  value: string,
): WizardIntegration | undefined {
  return INTEGRATIONS_BY_KEY.get(integrationKey(value));
}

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
  "react-router": async (options) => {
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
  "apple-snapshots": async (options, appleSnapshotsTargets) => {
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
  "react-native": async (options) => {
    const { runReactNativeWizard } =
      await import("./react-native/react-native-wizard.js");
    await runReactNativeWizard(options);
  },
};

/** Whether `integration` has a flow in this version. */
export function hasWizardRunner(integration: WizardIntegration): boolean {
  return integration in WIZARD_RUNNERS;
}

/**
 * The integration whose wizard sets up projects of the Sentry `platform`,
 * or `undefined` when no wizard in this version does.
 */
export function wizardForPlatform(
  platform: string,
): WizardIntegration | undefined {
  const integration = WIZARD_INTEGRATIONS.find((entry) =>
    entry.platforms.some((covered: string) => covered === platform),
  );
  return integration && hasWizardRunner(integration.id)
    ? integration.id
    : undefined;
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
 */
export async function runWizard(args: RunWizardArgs): Promise<void> {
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
 * Run a wizard as `sentry wizard` does: like {@link runWizard}, but a wizard
 * that stops itself, after explaining why, sets the exit code instead of
 * throwing.
 */
export async function launchWizard(args: RunWizardArgs): Promise<void> {
  try {
    await runWizard(args);
  } catch (error) {
    if (!(error instanceof WizardExitError)) {
      throw error;
    }
    process.exitCode = error.exitCode;
  }
}

/** Ask which integration to set up, out of the ones that have a flow. */
async function askForIntegration(): Promise<WizardIntegration> {
  clack.intro(`Sentry Wizard ${CLI_VERSION}`);
  const integration = await abortIfCancelled(
    clack.select<WizardIntegration>({
      id: "integration",
      message: "What do you want to set up?",
      options: WIZARD_INTEGRATIONS.filter(({ id }) => hasWizardRunner(id)).map(
        ({ id, label }) => ({ value: id, label }),
      ),
    }),
  );
  clack.outro(`Starting ${integration} setup`);
  return integration;
}
