/**
 * Output schemas of the `sentry docs` commands.
 */

import {
  array,
  boolean,
  description,
  object,
  optional,
  pipe,
  string,
} from "valibot";

/** `docs list`: the docs service's matches, as it sends them. */
export const DocsListOutputSchema = object({
  results: pipe(
    array(
      object({
        title: string(),
        url: string(),
        description: optional(string()),
      }),
    ),
    description("Matching pages: title, URL and description"),
  ),
});

/** `docs query`: the docs service's answer, plus the context sent with it. */
export const DocsQueryOutputSchema = object({
  answer: pipe(string(), description("The answer")),
  sources: pipe(array(string()), description("URLs of the pages it used")),
  detectedContext: pipe(
    object({
      frameworks: array(string()),
      languages: array(string()),
      sentryConfigured: boolean(),
    }),
    description(
      "Project context found in the current directory and sent with the question: frameworks, languages, and whether Sentry is set up",
    ),
  ),
});
