/** `sentry wizard angular`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "angular",
  label: "Angular",
  platforms: ["javascript-angular"],
  run: async (options) => {
    const { runAngularWizard } = await import("./angular-wizard.js");
    await runAngularWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
