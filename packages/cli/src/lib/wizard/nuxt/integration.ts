/** `sentry wizard nuxt`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "nuxt",
  label: "Nuxt",
  platforms: ["javascript-nuxt"],
  run: async (options) => {
    const { runNuxtWizard } = await import("./nuxt-wizard.js");
    await runNuxtWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
