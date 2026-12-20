/** `sentry wizard react-native`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "react-native",
  label: "React Native",
  platforms: ["react-native", "expo"],
  run: async (options) => {
    const { runReactNativeWizard } = await import("./react-native-wizard.js");
    await runReactNativeWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
