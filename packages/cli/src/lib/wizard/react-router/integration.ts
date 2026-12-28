/** `sentry wizard react-router`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "react-router",
  label: "React Router",
  platforms: ["javascript-react-router"],
  run: async (options) => {
    const { runReactRouterWizard } = await import("./react-router-wizard.js");
    await runReactRouterWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
