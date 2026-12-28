/**
 * sentry auth token
 *
 * Print the stored authentication token (unmasked).
 * Useful for piping to other commands or scripts.
 */

import type { SentryContext } from "../../context.js";
import { AuthTokenOutputSchema } from "../../generated/output-schemas/auth.js";
import { buildCommand } from "../../lib/command.js";
import { getAuthToken } from "../../lib/db/auth.js";
import { AuthError } from "../../lib/errors.js";
import { CommandOutput } from "../../lib/formatters/output.js";

export const tokenCommand = buildCommand({
  docs: {
    brief: "Print the stored authentication token",
    fullDescription:
      "Print the stored authentication token to stdout.\n\n" +
      "This outputs the raw token without any formatting, making it suitable for " +
      "piping to other commands or scripts.",
    examples: [
      {
        description: "Print the stored auth token",
        run: "auth token",
      },
    ],
  },
  parameters: {},
  output: { human: (token: string) => token, schema: AuthTokenOutputSchema },
  // sync body but async generator required by buildCommand
  async *func(this: SentryContext) {
    const token = getAuthToken();
    if (!token) {
      throw new AuthError("not_authenticated");
    }
    return yield new CommandOutput(token);
  },
});
