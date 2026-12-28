/** `sentry wizard remix`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "remix",
  label: "Remix",
  platforms: ["javascript-remix"],
  run: async (options) => {
    const { runRemixWizard } = await import("./remix-wizard.js");
    await runRemixWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
