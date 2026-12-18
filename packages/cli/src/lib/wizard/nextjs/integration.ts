/** `sentry wizard nextjs`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "nextjs",
  label: "Next.js",
  platforms: ["javascript-nextjs"],
  run: async (options) => {
    const { runNextjsWizard } = await import("./nextjs-wizard.js");
    await runNextjsWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
