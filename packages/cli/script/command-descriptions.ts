/**
 * Command descriptions for the docs pages, and the check that a page's
 * hand-written fragment doesn't repeat them.
 */

import { marked, type Token } from "marked";
import {
  isCommand,
  publicTargetPaths,
  type RouteMap,
} from "../src/lib/introspect.js";

/** A line of a layout that depends on its spaces, such as an aligned list. */
const INDENTED_RE = /^\s{2,}\S/;

const LIST_ITEM_RE = /^[-*] /m;

/** Longest run of words a fragment may share with a command's description. */
const MAX_SHARED_WORDS = 7;

const WORD_RE = /[\p{L}\p{N}]+(?:[-_./'][\p{L}\p{N}]+)*/gu;

/** Escape what markdown would read as HTML or emphasis, outside code spans. */
function escapeProse(text: string): string {
  return text
    .split(/(`[^`]*`)/)
    .map((part) =>
      part.startsWith("`")
        ? part
        : part.replaceAll("<", "&lt;").replaceAll("*", "\\*"),
    )
    .join("");
}

/** Put the indented lines of a paragraph in a code block, to keep the layout. */
function formatParagraph(paragraph: string): string {
  if (LIST_ITEM_RE.test(paragraph)) return paragraph;
  const parts: { indented: boolean; lines: string[] }[] = [];
  for (const line of paragraph.split("\n")) {
    const indented = INDENTED_RE.test(line);
    const last = parts.at(-1);
    if (last?.indented === indented) last.lines.push(line);
    else parts.push({ indented, lines: [line] });
  }
  return parts
    .map(({ indented, lines }) =>
      indented
        ? ["```text", ...lines.map((line) => line.slice(2)), "```"].join("\n")
        : escapeProse(lines.join("\n")),
    )
    .join("\n\n");
}

/** Render a `fullDescription`, which is laid out for a terminal, as markdown. */
export function formatDescription(description: string): string {
  return description
    .split(/\n{2,}/)
    .map(formatParagraph)
    .join("\n\n");
}

/**
 * What `--help` says each command does, without its JSON fields and examples,
 * by the path of the command, such as `sentry issue list`.
 */
export function commandDescriptions(routes: RouteMap): Map<string, string> {
  return new Map(
    [...publicTargetPaths(routes)].flatMap(([target, path]) =>
      isCommand(target)
        ? [
            [
              ["sentry", ...path].join(" "),
              target.__fullDescription ?? target.brief,
            ],
          ]
        : [],
    ),
  );
}

/** The text of each paragraph, list item, table cell, and heading. */
function textBlocks(tokens: readonly Token[]): string[] {
  return tokens.flatMap((token): string[] => {
    if (token.type === "code" || token.type === "html") return [];
    if (token.type === "table")
      return [...token.header, ...token.rows.flat()].map((cell) => cell.text);
    if (token.type === "list")
      return token.items.flatMap((item: Token) =>
        textBlocks("tokens" in item ? (item.tokens ?? []) : []),
      );
    if (token.type === "blockquote") return textBlocks(token.tokens ?? []);
    return "text" in token ? [token.text] : [];
  });
}

/** Each run of `MAX_SHARED_WORDS + 1` words, with the words as written. */
function wordRuns(text: string): Map<string, string> {
  const words = text.match(WORD_RE) ?? [];
  const runs = new Map<string, string>();
  for (let end = MAX_SHARED_WORDS + 1; end <= words.length; end++) {
    const run = words.slice(end - MAX_SHARED_WORDS - 1, end).join(" ");
    runs.set(run.toLowerCase(), run);
  }
  return runs;
}

/**
 * Find text that a docs fragment repeats from a command description, which the
 * page already shows. Returns the first shared run of words of each paragraph.
 */
export function findRepeatedText(
  fragment: string,
  description: string,
): string[] {
  const shown = new Set(
    description.split(/\n{2,}/).flatMap((text) => [...wordRuns(text).keys()]),
  );
  return textBlocks(marked.lexer(fragment)).flatMap((text) => {
    const repeated = [...wordRuns(text)].find(([run]) => shown.has(run));
    return repeated ? [repeated[1]] : [];
  });
}
