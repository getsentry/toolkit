/**
 * sentry attribute context details
 *
 * Replace a custom attribute's details: longer notes than its brief. The
 * attribute needs context first, which `attribute context brief` creates.
 */

import { buildContextFieldCommand } from "./field-command.js";
import {
  detailsUsageHint,
  parseContextDetailsArguments,
} from "./positional.js";

export const detailsCommand = buildContextFieldCommand({
  name: "details",
  docs: {
    brief: "Change a custom attribute's details",
    fullDescription:
      "Details are longer notes than the brief, such as units or when the " +
      "attribute is set. They replace the stored details. The attribute needs " +
      "context first: give it a brief with `sentry attribute context brief`.",
    examples: [
      {
        description: "Add notes to an attribute's context in one project",
        run: "attribute context details my-org/web cart.total Includes tax and shipping --type number",
      },
      {
        description: "Add notes to the organization-wide context",
        run: "attribute context details my-org/ cart.total Includes tax and shipping --type number",
      },
    ],
  },
  placeholder: "attribute details",
  valueBrief: "<details>",
  usageHint: detailsUsageHint,
  parse: parseContextDetailsArguments,
  toFields: (additionalContext) => ({ additionalContext }),
});
