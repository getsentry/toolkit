/**
 * sentry attribute context brief
 *
 * Save a custom attribute's brief, for one project or the whole
 * organization. The brief creates the attribute's context when it has none;
 * its details and examples stay as they are.
 */

import { buildContextFieldCommand } from "./field-command.js";
import {
  briefUsageHint,
  MAX_BRIEF_LENGTH,
  parseContextBriefArguments,
} from "./positional.js";

export const briefCommand = buildContextFieldCommand({
  name: "brief",
  docs: {
    brief: "Create or change a custom attribute's brief",
    fullDescription:
      `The brief is a short description, up to ${MAX_BRIEF_LENGTH} characters. ` +
      "Giving an attribute a brief creates its context; then add longer notes " +
      "with `sentry attribute context details` and example values with " +
      "`sentry attribute context examples`. Organization-wide context " +
      "(`<org>/`) applies to projects that have none of their own.",
    examples: [
      {
        description: "Describe an attribute in one project",
        run: "attribute context brief my-org/web cart.total Total cart value in USD --type number",
      },
      {
        description: "Describe it for the whole organization",
        run: "attribute context brief my-org/ cart.total Total cart value in USD --type number",
      },
      {
        description: "Give the attribute as a typed key",
        run: "attribute context brief my-org/web 'tags[cart.total,number]' Total cart value in USD",
      },
    ],
  },
  placeholder: "attribute brief",
  valueBrief: "<brief>",
  usageHint: briefUsageHint,
  parse: parseContextBriefArguments,
  toFields: (brief) => ({ brief }),
});
