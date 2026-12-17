/**
 * sentry attribute context examples
 *
 * Replace a custom attribute's example values. The attribute needs context
 * first, which `attribute context brief` creates.
 */

import { buildContextFieldCommand } from "./field-command.js";
import {
  examplesUsageHint,
  parseContextExamplesArguments,
} from "./positional.js";

export const examplesCommand = buildContextFieldCommand({
  name: "examples",
  docs: {
    brief: "Replace a custom attribute's example values",
    fullDescription:
      "Each argument after the attribute is one example value; quote a " +
      "value that holds spaces. They replace the stored examples. The " +
      "attribute needs context first: give it a brief with " +
      "`sentry attribute context brief`.",
    examples: [
      {
        description: "Set an attribute's examples in one project",
        run: "attribute context examples my-org/web cart.total 19.99 250 --type number",
      },
      {
        description: "Set them by typed key, with a value that holds a space",
        run: "attribute context examples my-org/web 'tags[checkout.step,string]' cart 'payment details'",
      },
    ],
  },
  placeholder: "attribute example",
  valueBrief: "<example>...",
  usageHint: examplesUsageHint,
  parse: parseContextExamplesArguments,
  toFields: (examples) => ({ examples }),
});
