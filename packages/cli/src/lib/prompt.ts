/**
 * Interactive terminal prompts, backed by `@clack/prompts`.
 *
 * `@clack/prompts` loads only when a command asks a question, and never in the
 * shell completion bundle.
 *
 * @module
 */

import type { Option } from "@clack/prompts";

/** Options for a yes/no prompt. */
type ConfirmPromptOptions = { type: "confirm"; initial?: boolean };

/** Options for a free-text prompt. */
type TextPromptOptions = {
  type: "text";
  placeholder?: string;
  initial?: string;
  default?: string;
};

/** Options for picking one of a fixed set of values. */
type SelectPromptOptions<V extends string> = {
  type: "select";
  options: readonly { value: V; label: string; hint?: string }[];
  initial?: V;
};

/**
 * Set to `true` by esbuild in the `dist/complete.cjs` bundle (see
 * `script/bundle.ts`), so the `@clack/prompts` import below stays out of the
 * shell completion bundle. Undefined when running from source.
 */
declare const SENTRY_CLI_COMPLETION_BUILD: boolean | undefined;

/**
 * Ask the user a question on the terminal.
 *
 * Resolves to the answer, or to clack's cancel symbol when the user presses
 * Ctrl+C, so callers check for `=== true` or `typeof answer === "string"`.
 */
export function prompt(
  message: string,
  opts: ConfirmPromptOptions,
): Promise<boolean | symbol>;
export function prompt(
  message: string,
  opts: TextPromptOptions,
): Promise<string | symbol>;
export function prompt<V extends string>(
  message: string,
  opts: SelectPromptOptions<V>,
): Promise<V | symbol>;
export async function prompt<V extends string>(
  message: string,
  opts: ConfirmPromptOptions | TextPromptOptions | SelectPromptOptions<V>,
): Promise<boolean | string | symbol> {
  if (
    typeof SENTRY_CLI_COMPLETION_BUILD !== "undefined" &&
    SENTRY_CLI_COMPLETION_BUILD
  ) {
    throw new Error("Prompts are not available during shell completion.");
  } else {
    // The `else` lets esbuild drop this import from the completion bundle.
    const clack = await import("@clack/prompts");
    if (opts.type === "confirm") {
      return await clack.confirm({
        message,
        ...(opts.initial !== undefined && { initialValue: opts.initial }),
      });
    }
    if (opts.type === "select") {
      return await clack.select<V>({
        message,
        // clack's Option<V> is conditional on V, which TypeScript can't
        // resolve for a generic V.
        options: [...opts.options] as Option<V>[],
        ...(opts.initial !== undefined && { initialValue: opts.initial }),
      });
    }
    return await clack.text({
      message,
      ...(opts.placeholder !== undefined && { placeholder: opts.placeholder }),
      ...(opts.initial !== undefined && { initialValue: opts.initial }),
      ...(opts.default !== undefined && { defaultValue: opts.default }),
    });
  }
}
