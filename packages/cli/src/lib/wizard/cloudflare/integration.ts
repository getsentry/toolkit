/** `sentry wizard cloudflare`. Its flow loads on demand. */

import type { WizardIntegrationDefinition } from "../utils/types.js";

export const integration = {
  id: "cloudflare",
  label: "Cloudflare",
  platforms: ["node-cloudflare-pages", "node-cloudflare-workers"],
  run: async (options) => {
    const { runCloudflareWizard } = await import("./cloudflare-wizard.js");
    await runCloudflareWizard(options);
  },
} as const satisfies WizardIntegrationDefinition;
