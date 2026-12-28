/** `sentry wizard sveltekit`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "sveltekit",
  label: "SvelteKit",
  platforms: ["javascript-sveltekit"],
  run: async (options) => {
    const { runSvelteKitWizard } = await import("./sveltekit-wizard.js");
    await runSvelteKitWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
