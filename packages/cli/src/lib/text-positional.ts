/**
 * Free text taken as unquoted words, such as
 * `sentry cli feedback the issue view is confusing` or
 * `sentry issue comment CLI-G5 started after the deploy`.
 *
 * The shell splits the text into words; the command joins them back with
 * single spaces, so quoting is optional. Quote text that holds shell
 * characters (`#`, `*`, `;`) or spacing that must survive.
 */

import { parseText } from "./completion-target.js";

/**
 * A positional that takes free text as one or more words. `func` gets the
 * words as `...words: string[]`; join them with {@link joinTextWords}.
 *
 * @param options.placeholder - Name of the text in usage lines
 * @param options.brief - Help text for the text
 */
export function textPositional(options: {
  readonly placeholder: string;
  readonly brief: string;
}) {
  return {
    kind: "array",
    parameter: {
      placeholder: options.placeholder,
      brief: options.brief,
      parse: parseText,
    },
  } as const;
}

/**
 * The words of free text as one string, joined with single spaces and
 * trimmed; empty when there are no words.
 */
export function joinTextWords(words: readonly string[]): string {
  return words.join(" ").trim();
}
