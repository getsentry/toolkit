/** `sentry wizard sourcemaps`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "sourcemaps",
  label: "Configure Source Maps Upload",
  platforms: [],
  run: async (options) => {
    const { runSourcemapsWizard } = await import("./sourcemaps-wizard.js");
    await runSourcemapsWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
