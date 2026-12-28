/**
 * Types shared by the setup wizards: the integration each flow registers, the
 * options `sentry wizard` passes to a flow, the Sentry project a flow sets up,
 * and feature prompts.
 */

import type { ParsedOrgProject } from "../../arg-parsing.js";
import type { AppleSnapshotsWizardOptions } from "../apple/options.js";
import type { WizardAnswerFlag } from "./answers.js";

/** `--app-target` and `--hosted-test-target`, which only Apple Snapshots reads. */
export type AppleSnapshotsTargets = Pick<
  AppleSnapshotsWizardOptions,
  "appTarget" | "hostedTestTarget"
>;

/**
 * An integration `sentry wizard` accepts. Each one exports its definition as
 * `integration` from an `integration.ts` in its own directory, and
 * `script/generate-wizard-integrations.ts` collects them into
 * `src/generated/wizard-integrations.ts`. Adding an integration takes no
 * edit outside its directory.
 */
export type WizardIntegrationDefinition = {
  /**
   * Kebab-case, like the CLI's commands. Other spellings, such as
   * `@sentry/wizard -i`'s `reactNative`, resolve to it.
   */
  readonly id: string;
  /** The name the integration picker shows. */
  readonly label: string;
  /** The Sentry platform IDs it sets up, which `sentry platform list` shows. */
  readonly platforms: readonly string[];
  /**
   * Runs the flow. It loads the flow with a dynamic `import()`, so a run
   * loads only the flow it needs (and its heavy dependencies, such as
   * magicast).
   */
  readonly run: (
    options: WizardOptions,
    appleSnapshotsTargets: AppleSnapshotsTargets,
  ) => Promise<void>;
};

export interface SentryProjectData {
  id: string;
  slug: string;
  organization: {
    id: string;
    name: string;
    slug: string;
  };
  keys: [{ dsn: { public: string } }];
}

export type PreselectedProject = {
  project: SentryProjectData;
  authToken: string;
  selfHosted: boolean;
};

export type WizardOptions = {
  /**
   * Controls whether the wizard should send telemetry data to Sentry.
   */
  telemetryEnabled: boolean;

  /**
   * The org and project from `sentry wizard <org>/<project>`, resolved after
   * the login: an org and project skip both pickers, an org (`<org>/`) skips
   * the org picker. Unset or auto-detect: the user picks both.
   */
  target?: ParsedOrgProject | undefined;

  /**
   * If this is set, the wizard will skip the login and project selection step.
   */
  preSelectedProject?: PreselectedProject | undefined;

  /**
   * Force-install the SDK package to continue with the installation in case
   * any package manager checks are failing (e.g. peer dependency versions).
   *
   * Use with caution and only if you know what you're doing.
   *
   * Does not apply to all wizard flows (currently NPM only)
   */
  forceInstall?: boolean | undefined;

  /**
   * If this is set, the wizard will ignore any git changes in the project and not prompt for confirmation.
   * `sentry wizard --force` sets it, together with {@link forceInstall}.
   */
  ignoreGitChanges?: boolean | undefined;

  /**
   * Enable Spotlight mode for local development without Sentry authentication.
   * When enabled:
   * - Skips login and project selection
   * - Uses empty DSN
   * - Skips auth token file creation
   * `sentry wizard` turns it on when `SENTRY_SPOTLIGHT` is set.
   */
  spotlight?: boolean | undefined;
};

export interface Feature {
  id: string;
  /** The `sentry wizard` flag that answers this question; it also words it */
  flag: WizardAnswerFlag;
  enabledHint?: string | undefined;
  disabledHint?: string | undefined;
}
