/**
 * Pick and run a setup wizard for `sentry wizard`.
 *
 * Each integration registers itself with an `integration.ts` in its own
 * directory (see {@link WizardIntegrationDefinition}), and loads its flow
 * with a dynamic `import()` when it runs.
 */

import { WIZARD_INTEGRATION_DEFINITIONS } from "../../generated/wizard-integrations.js";
import { CLI_VERSION } from "../constants.js";
import { WizardExitError } from "../errors.js";
import { abortIfCancelled } from "./utils/clack/index.js";
import { clack } from "./utils/clack/prompts.js";
import { noteIntegration } from "./utils/json-output.js";
import type {
  AppleSnapshotsTargets,
  WizardIntegrationDefinition,
  WizardOptions,
} from "./utils/types.js";

/** An integration id `sentry wizard` accepts. */
export type WizardIntegration =
  (typeof WIZARD_INTEGRATION_DEFINITIONS)[number]["id"];

/**
 * The integrations `sentry wizard` accepts, by id, in the order the picker
 * lists them. Any other spelling of an id resolves through
 * {@link resolveIntegrationId}.
 */
export const WIZARD_INTEGRATIONS: readonly (WizardIntegrationDefinition & {
  readonly id: WizardIntegration;
})[] = [...WIZARD_INTEGRATION_DEFINITIONS].sort((a, b) =>
  a.id.localeCompare(b.id),
);

/** Sentry platform identifiers of the wizards, used for new projects. */
export type WizardPlatform =
  (typeof WIZARD_INTEGRATION_DEFINITIONS)[number]["platforms"][number];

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

const INTEGRATIONS_BY_ID = Object.fromEntries(
  WIZARD_INTEGRATIONS.map((integration) => [integration.id, integration]),
) as Readonly<Record<WizardIntegration, WizardIntegrationDefinition>>;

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

/**
 * The integration whose wizard sets up projects of the Sentry `platform`,
 * or `undefined` when no wizard does.
 */
export function wizardForPlatform(
  platform: string,
): WizardIntegration | undefined {
  return WIZARD_INTEGRATIONS.find((integration) =>
    integration.platforms.includes(platform),
  )?.id;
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
 */
export async function runWizard(args: RunWizardArgs): Promise<void> {
  const integration = args.integration ?? (await askForIntegration());
  noteIntegration(integration);

  await INTEGRATIONS_BY_ID[integration].run(
    args.wizardOptions,
    args.appleSnapshotsTargets ?? {},
  );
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

/** Ask which integration to set up. */
async function askForIntegration(): Promise<WizardIntegration> {
  clack.intro(`Sentry Wizard ${CLI_VERSION}`);
  const integration = await abortIfCancelled(
    clack.select<WizardIntegration>({
      id: "integration",
      message: "What do you want to set up?",
      options: WIZARD_INTEGRATIONS.map(({ id, label }) => ({
        value: id,
        label,
      })),
    }),
  );
  clack.outro(`Starting ${integration} setup`);
  return integration;
}
