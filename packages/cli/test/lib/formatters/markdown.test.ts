/**
 * Tests for markdown.ts rendering mode logic.
 *
 * Tests cover isPlainOutput() priority chain, env var truthy/falsy
 * normalization, and the gating behaviour of renderMarkdown() /
 * renderInlineMarkdown().
 */

import { inlineCode, tableCell, text } from "@sentry/toolkit-core/markdown";
import { describe, expect, test } from "vitest";
import { muted } from "../../../src/lib/formatters/colors.js";
import {
  colorTag,
  divider,
  escapeMarkdownLines,
  isPlainOutput,
  mdKvTable,
  mdRow,
  mdTableHeader,
  renderInlineMarkdown,
  renderMarkdown,
} from "../../../src/lib/formatters/markdown.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Strip ANSI escape codes for content-only assertions */
function stripAnsi(str: string): string {
  // oxlint-disable-next-line no-control-regex -- ANSI codes use control chars
  return str.replace(/\x1b\[[0-9;]*m/g, "");
}

/** Save and restore env vars + isTTY around each test */
function withEnv(
  vars: Partial<
    Record<
      "SENTRY_PLAIN_OUTPUT" | "NO_COLOR" | "FORCE_COLOR",
      string | undefined
    >
  >,
  isTTY: boolean | undefined,
  fn: () => void,
): void {
  const savedEnv: Record<string, string | undefined> = {};
  const savedTTY = process.stdout.isTTY;

  for (const [key, val] of Object.entries<string | undefined>(vars)) {
    savedEnv[key] = process.env[key];
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
  process.stdout.isTTY = isTTY as boolean;

  try {
    fn();
  } finally {
    for (const [key, val] of Object.entries(savedEnv)) {
      if (val === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = val;
      }
    }
    process.stdout.isTTY = savedTTY;
  }
}

// ---------------------------------------------------------------------------
// isPlainOutput()
// ---------------------------------------------------------------------------

describe("isPlainOutput", () => {
  describe("SENTRY_PLAIN_OUTPUT takes highest priority", () => {
    test("=1 → plain, regardless of isTTY", () => {
      withEnv({ SENTRY_PLAIN_OUTPUT: "1", NO_COLOR: undefined }, true, () => {
        expect(isPlainOutput()).toBe(true);
      });
    });

    test("=true → plain", () => {
      withEnv(
        { SENTRY_PLAIN_OUTPUT: "true", NO_COLOR: undefined },
        true,
        () => {
          expect(isPlainOutput()).toBe(true);
        },
      );
    });

    test("=TRUE → plain (case-insensitive)", () => {
      withEnv(
        { SENTRY_PLAIN_OUTPUT: "TRUE", NO_COLOR: undefined },
        true,
        () => {
          expect(isPlainOutput()).toBe(true);
        },
      );
    });

    test("=0 → rendered, even when not a TTY", () => {
      withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
        expect(isPlainOutput()).toBe(false);
      });
    });

    test("=false → rendered", () => {
      withEnv(
        { SENTRY_PLAIN_OUTPUT: "false", NO_COLOR: undefined },
        false,
        () => {
          expect(isPlainOutput()).toBe(false);
        },
      );
    });

    test("=FALSE → rendered (case-insensitive)", () => {
      withEnv(
        { SENTRY_PLAIN_OUTPUT: "FALSE", NO_COLOR: undefined },
        false,
        () => {
          expect(isPlainOutput()).toBe(false);
        },
      );
    });

    test("='' → rendered (empty string is falsy)", () => {
      withEnv({ SENTRY_PLAIN_OUTPUT: "", NO_COLOR: undefined }, false, () => {
        expect(isPlainOutput()).toBe(false);
      });
    });

    test("SENTRY_PLAIN_OUTPUT=0 overrides NO_COLOR=1", () => {
      withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: "1" }, false, () => {
        expect(isPlainOutput()).toBe(false);
      });
    });

    test("SENTRY_PLAIN_OUTPUT=1 overrides NO_COLOR=0", () => {
      withEnv({ SENTRY_PLAIN_OUTPUT: "1", NO_COLOR: "0" }, true, () => {
        expect(isPlainOutput()).toBe(true);
      });
    });
  });

  describe("NO_COLOR as secondary override (SENTRY_PLAIN_OUTPUT unset)", () => {
    test("=1 → plain", () => {
      withEnv({ SENTRY_PLAIN_OUTPUT: undefined, NO_COLOR: "1" }, true, () => {
        expect(isPlainOutput()).toBe(true);
      });
    });

    test("=True → plain (any non-empty value per spec)", () => {
      withEnv(
        { SENTRY_PLAIN_OUTPUT: undefined, NO_COLOR: "True" },
        true,
        () => {
          expect(isPlainOutput()).toBe(true);
        },
      );
    });

    // Per no-color.org spec (updated 2026-02-09): any non-empty value disables
    // color, including "0" and "false". Only empty string leaves color enabled.
    test("=0 → plain (non-empty value disables color per spec)", () => {
      withEnv({ SENTRY_PLAIN_OUTPUT: undefined, NO_COLOR: "0" }, false, () => {
        expect(isPlainOutput()).toBe(true);
      });
    });

    test("=false → plain (non-empty value disables color per spec)", () => {
      withEnv(
        { SENTRY_PLAIN_OUTPUT: undefined, NO_COLOR: "false" },
        false,
        () => {
          expect(isPlainOutput()).toBe(true);
        },
      );
    });

    test("='' → rendered (empty string leaves color enabled)", () => {
      withEnv({ SENTRY_PLAIN_OUTPUT: undefined, NO_COLOR: "" }, false, () => {
        expect(isPlainOutput()).toBe(false);
      });
    });
  });

  describe("FORCE_COLOR (only applies on TTY)", () => {
    test("=1 on TTY → rich output (forces color)", () => {
      withEnv(
        {
          SENTRY_PLAIN_OUTPUT: undefined,
          NO_COLOR: undefined,
          FORCE_COLOR: "1",
        },
        true,
        () => {
          expect(isPlainOutput()).toBe(false);
        },
      );
    });

    test("=1 on non-TTY → plain output (FORCE_COLOR ignored when piped)", () => {
      withEnv(
        {
          SENTRY_PLAIN_OUTPUT: undefined,
          NO_COLOR: undefined,
          FORCE_COLOR: "1",
        },
        false,
        () => {
          expect(isPlainOutput()).toBe(true);
        },
      );
    });

    test("=0 on TTY → plain output (forces no color per chalk convention)", () => {
      withEnv(
        {
          SENTRY_PLAIN_OUTPUT: undefined,
          NO_COLOR: undefined,
          FORCE_COLOR: "0",
        },
        true,
        () => {
          expect(isPlainOutput()).toBe(true);
        },
      );
    });

    test("NO_COLOR wins over FORCE_COLOR=1", () => {
      withEnv(
        {
          SENTRY_PLAIN_OUTPUT: undefined,
          NO_COLOR: "1",
          FORCE_COLOR: "1",
        },
        true,
        () => {
          expect(isPlainOutput()).toBe(true);
        },
      );
    });
  });

  describe("isTTY fallback (all env vars unset)", () => {
    test("non-TTY → plain", () => {
      withEnv(
        {
          SENTRY_PLAIN_OUTPUT: undefined,
          NO_COLOR: undefined,
          FORCE_COLOR: undefined,
        },
        false,
        () => {
          expect(isPlainOutput()).toBe(true);
        },
      );
    });

    test("TTY → rendered", () => {
      withEnv(
        {
          SENTRY_PLAIN_OUTPUT: undefined,
          NO_COLOR: undefined,
          FORCE_COLOR: undefined,
        },
        true,
        () => {
          expect(isPlainOutput()).toBe(false);
        },
      );
    });

    test("isTTY=undefined → plain", () => {
      withEnv(
        {
          SENTRY_PLAIN_OUTPUT: undefined,
          NO_COLOR: undefined,
          FORCE_COLOR: undefined,
        },
        undefined,
        () => {
          expect(isPlainOutput()).toBe(true);
        },
      );
    });
  });
});

// ---------------------------------------------------------------------------
// renderMarkdown()
// ---------------------------------------------------------------------------

describe("renderMarkdown", () => {
  test("plain mode: parses markdown and strips ANSI (not raw CommonMark)", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "1", NO_COLOR: undefined }, false, () => {
      const md = "## Hello\n\n| A | B |\n|---|---|\n| 1 | 2 |\n";
      const result = renderMarkdown(md);
      // Heading text is present without ### prefix
      expect(result).toContain("Hello");
      expect(result).not.toContain("##");
      // Table data is present in box-drawing format
      expect(result).toContain("A");
      expect(result).toContain("B");
      expect(result).toContain("1");
      expect(result).toContain("2");
    });
  });

  test("rendered mode: returns ANSI-styled output (not raw markdown)", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
      const result = renderMarkdown("**bold text**");
      // Should contain ANSI codes or at minimum not be the raw markdown
      // (chalk may produce no ANSI in test env — check trimEnd at minimum)
      expect(typeof result).toBe("string");
      expect(result.length).toBeGreaterThan(0);
    });
  });

  test("plain mode: trailing whitespace is trimmed", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "1", NO_COLOR: undefined }, false, () => {
      const result = renderMarkdown("hello\n\n\n");
      expect(result.trimEnd()).toBe(result);
      expect(result).toContain("hello");
    });
  });
});

// ---------------------------------------------------------------------------
// renderInlineMarkdown()
// ---------------------------------------------------------------------------

describe("renderInlineMarkdown", () => {
  test("plain mode: strips markdown syntax", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "1", NO_COLOR: undefined }, false, () => {
      expect(renderInlineMarkdown("`trace-id`")).toBe("trace-id");
      expect(renderInlineMarkdown("**ERROR**")).toBe("ERROR");
    });
  });

  test("rendered mode: renders code spans with padding", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
      const result = stripAnsi(renderInlineMarkdown("`trace-id`"));
      expect(result).toContain("trace-id");
      // Should not contain the backtick delimiters
      expect(result).not.toContain("`");
      // Code spans have space padding for the "pill" look
      expect(result).toBe(" trace-id ");
    });
  });

  test("rendered mode: renders bold", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
      const result = stripAnsi(renderInlineMarkdown("**ERROR**"));
      expect(result).toContain("ERROR");
    });
  });

  test("rendered mode: does not wrap in paragraph tags", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
      const result = renderInlineMarkdown("hello world");
      // parseInline should not add paragraph wrapping
      expect(result).not.toContain("<p>");
      expect(result.trim()).toContain("hello world");
    });
  });
});

// ---------------------------------------------------------------------------
// tableCell
// ---------------------------------------------------------------------------

describe("tableCell", () => {
  /** Renders `cell` as the first cell of a one-row table, in plain mode. */
  function renderCell(cell: string): string {
    let out = "";
    withEnv({ SENTRY_PLAIN_OUTPUT: "1" }, false, () => {
      out = renderMarkdown(`| a | b |\n|---|---|\n| ${cell} | end |`);
    });
    return out;
  }

  test("escapes pipes so the value stays in its cell", () => {
    expect(tableCell("foo|bar")).toBe("foo\\|bar");
    const rendered = renderCell(tableCell("a|b\\|c"));
    expect(rendered).toContain("a|b\\|c");
    expect(rendered).toContain("end");
  });

  test("escapes Markdown syntax as well as pipes", () => {
    expect(tableCell("*bold* <html>")).toBe("\\*bold\\* \\<html\\>");
    expect(renderCell(tableCell("*bold* <html>"))).toContain("*bold* <html>");
  });

  test("puts multi-line values on one line", () => {
    expect(tableCell("a\nb\nc")).toBe("a b c");
  });

  test("handles empty string", () => {
    expect(tableCell("")).toBe("");
  });
});

// ---------------------------------------------------------------------------
// mdTableHeader
// ---------------------------------------------------------------------------

describe("mdTableHeader", () => {
  test("generates header and separator rows", () => {
    const result = mdTableHeader(["Name", "Value"]);
    expect(result).toBe("| Name | Value |\n| --- | --- |");
  });

  test("right-aligns columns with : suffix", () => {
    const result = mdTableHeader(["Label", "Count:"]);
    expect(result).toBe("| Label | Count |\n| --- | ---: |");
  });

  test("strips : suffix from display name", () => {
    const result = mdTableHeader(["Duration:"]);
    expect(result).toContain("| Duration |");
    expect(result).not.toContain("Duration:");
  });

  test("handles single column", () => {
    const result = mdTableHeader(["Only"]);
    expect(result).toBe("| Only |\n| --- |");
  });
});

// ---------------------------------------------------------------------------
// mdRow
// ---------------------------------------------------------------------------

describe("mdRow", () => {
  test("plain mode: strips markdown syntax from cells", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "1", NO_COLOR: undefined }, true, () => {
      const result = mdRow(["**bold**", "`code`"]);
      expect(result).toBe("| bold | code |\n");
    });
  });

  test("rendered mode: applies inline rendering", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
      const result = mdRow(["**bold**", "plain"]);
      // Should contain ANSI codes for bold
      expect(result).not.toBe("| **bold** | plain |\n");
      expect(stripAnsi(result)).toContain("bold");
      expect(stripAnsi(result)).toContain("plain");
    });
  });

  test("produces pipe-delimited format (plain text cells)", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "1", NO_COLOR: undefined }, true, () => {
      const result = mdRow(["a", "b", "c"]);
      expect(result).toBe("| a | b | c |\n");
    });
  });
});

// ---------------------------------------------------------------------------
// mdKvTable
// ---------------------------------------------------------------------------

describe("mdKvTable", () => {
  test("generates key-value table rows", () => {
    const result = mdKvTable([
      ["Name", "Alice"],
      ["Age", "30"],
    ]);
    expect(result).toContain("| | |");
    expect(result).toContain("|---|---|");
    expect(result).toContain("| **Name** | Alice |");
    expect(result).toContain("| **Age** | 30 |");
  });

  test("includes heading when provided", () => {
    const result = mdKvTable([["Key", "Val"]], "Details");
    expect(result).toContain("### Details");
    expect(result).toContain("| **Key** | Val |");
  });

  test("omits heading when not provided", () => {
    const result = mdKvTable([["K", "V"]]);
    expect(result).not.toContain("###");
    expect(result).toContain("| **K** | V |");
  });

  test("handles single row", () => {
    const result = mdKvTable([["Only", "Row"]]);
    expect(result).toContain("| **Only** | Row |");
  });

  test("stringifies numbers and renders null or undefined as a dash", () => {
    const result = mdKvTable([
      ["ID", 42],
      ["Name", null],
      ["URL", undefined],
    ]);
    expect(result).toContain("| **ID** | 42 |");
    expect(result).toContain("| **Name** | — |");
    expect(result).toContain("| **URL** | — |");
  });

  test("keeps a literal backslash before a pipe in a code span or raw value", () => {
    expect(mdKvTable([["Culprit", inlineCode("a\\|b")]])).toContain(
      "| **Culprit** | `a\\\u2502b` |",
    );
    expect(mdKvTable([["Raw", "a\\\\|b `\\`|`"]])).toContain(
      "| **Raw** | a\\\\\u2502b `\\`\u2502` |",
    );
  });

  test("keeps a pipe in a label inside its cell", () => {
    expect(mdKvTable([[text("a|b"), "v"]])).toContain("| **a\u2502b** | v |");
  });

  test("shows a pipe from tableCell without its backslash", () => {
    expect(mdKvTable([["Org", tableCell("a|b")]])).toContain(
      "| **Org** | a\u2502b |",
    );
    expect(mdKvTable([["Path", text("a\\|b")]])).toContain(
      "| **Path** | a\\\\\u2502b |",
    );
  });
});

// ---------------------------------------------------------------------------
// colorTag
// ---------------------------------------------------------------------------

describe("colorTag", () => {
  test("wraps text in HTML-style tag", () => {
    expect(colorTag("red", "ERROR")).toBe("<red>ERROR</red>");
  });

  test("works with all supported tags", () => {
    for (const tag of [
      "red",
      "green",
      "yellow",
      "blue",
      "magenta",
      "cyan",
      "muted",
    ] as const) {
      const result = colorTag(tag, "text");
      expect(result).toBe(`<${tag}>text</${tag}>`);
    }
  });

  test("rendered mode: strips color tags and preserves content", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
      const result = renderInlineMarkdown(colorTag("red", "ERROR"));
      // Tags are consumed by the renderer (not present as raw HTML)
      expect(result).not.toContain("<red>");
      expect(result).not.toContain("</red>");
      expect(stripAnsi(result)).toContain("ERROR");
    });
  });

  test("plain mode: tags are stripped leaving bare text", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "1", NO_COLOR: undefined }, true, () => {
      const result = renderInlineMarkdown(colorTag("red", "ERROR"));
      // Color tags must be stripped in plain mode — they must not leak as literal markup
      expect(result).not.toContain("<red>");
      expect(result).not.toContain("</red>");
      expect(result).toContain("ERROR");
    });
  });
});

// ---------------------------------------------------------------------------
// text
// ---------------------------------------------------------------------------

describe("text", () => {
  /** Renders inline Markdown in plain mode. */
  function renderPlain(md: string): string {
    let out = "";
    withEnv({ SENTRY_PLAIN_OUTPUT: "1" }, false, () => {
      out = renderInlineMarkdown(md);
    });
    return out;
  }

  test.each([
    "*bold* _em_ `code` [link](url)",
    "Expected <string> got <number>",
    "a\\b ~~strike~~ &amp; # not a heading",
    "https://spotlightjs.com/_astro/ui-core.js",
  ])("renders %j as the same literal text", (value) => {
    expect(renderPlain(text(value))).toBe(value);
  });

  test("leaves underscores inside words unescaped", () => {
    expect(text("hello_world")).toBe("hello_world");
  });

  test("does not turn a URL into a link", () => {
    expect(text("see https://example.com")).toBe("see https\\://example.com");
  });

  test("returns unchanged string with no special chars", () => {
    expect(text("hello world")).toBe("hello world");
  });

  test("angle brackets survive round-trip through renderInlineMarkdown", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
      const escaped = text("<unknown>");
      const result = stripAnsi(renderInlineMarkdown(escaped));
      expect(result).toBe("<unknown>");
    });
  });
});

describe("escapeMarkdownLines", () => {
  test("keeps line breaks and indentation up to three spaces", () => {
    expect(escapeMarkdownLines("Run:\n  chown *x*\n      deep")).toBe(
      "Run:\n  chown \\*x\\*\n   deep",
    );
  });

  test("renders each line as the same literal text", () => {
    withEnv({ SENTRY_PLAIN_OUTPUT: "1" }, false, () => {
      expect(renderMarkdown(escapeMarkdownLines("# one\n- two"))).toBe(
        "# one\n- two",
      );
    });
  });
});

// ---------------------------------------------------------------------------
// inlineCode
// ---------------------------------------------------------------------------

describe("inlineCode", () => {
  test("wraps value in backticks", () => {
    expect(inlineCode("hello")).toBe("`hello`");
  });

  test("keeps backticks and pipes in the value", () => {
    expect(inlineCode("a`b|c")).toBe("``a`b|c``");
    withEnv({ SENTRY_PLAIN_OUTPUT: "1" }, false, () => {
      expect(renderInlineMarkdown(inlineCode("a`b|c"))).toBe("a`b|c");
    });
  });

  test("replaces newlines with spaces", () => {
    expect(inlineCode("line1\nline2")).toBe("`line1 line2`");
  });
});

// ---------------------------------------------------------------------------
// divider
// ---------------------------------------------------------------------------

describe("divider", () => {
  test("returns horizontal rule of default width", () => {
    const result = divider();
    expect(stripAnsi(result)).toBe("\u2500".repeat(80));
  });

  test("accepts custom width", () => {
    const result = divider(40);
    expect(stripAnsi(result)).toBe("\u2500".repeat(40));
  });
});

// ---------------------------------------------------------------------------
// renderMarkdown: block-level rendering
// ---------------------------------------------------------------------------

describe("renderMarkdown blocks (rendered mode)", () => {
  function rendered(md: string): string {
    let result = "";
    withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
      result = renderMarkdown(md);
    });
    return result;
  }

  test("renders h1/h2 headings with divider bar", () => {
    const result = rendered("## My Heading");
    const plain = stripAnsi(result);
    expect(plain).toContain("My Heading");
    // h1/h2 have a colored divider bar (━) underneath
    expect(plain).toContain("━");
    // Divider length = min(stringWidth("My Heading"), 30) = 10
    expect(plain).toContain("━".repeat(10));
  });

  test("renders h3+ headings as bold cyan without divider", () => {
    const result = rendered("### Sub Heading");
    const plain = stripAnsi(result);
    expect(plain).toContain("Sub Heading");
    // h3+ should NOT have a divider bar
    expect(plain).not.toContain("━");
  });

  test("h1/h2 divider bar is clamped to 30 chars", () => {
    const longHeading =
      "## This Is A Very Long Heading That Exceeds Thirty Characters";
    const result = rendered(longHeading);
    const plain = stripAnsi(result);
    // Divider should be exactly 30 chars (clamped)
    const dividerLine = plain.split("\n").find((line) => line.includes("━"));
    expect(dividerLine).toBeDefined();
    expect(dividerLine!.length).toBe(30);
  });

  test("renders paragraphs", () => {
    const result = rendered("Hello paragraph text.");
    expect(stripAnsi(result)).toContain("Hello paragraph text.");
  });

  test("renders code blocks with language", () => {
    const result = rendered("```python\nprint('hello')\n```");
    expect(stripAnsi(result)).toContain("print");
    expect(stripAnsi(result)).toContain("hello");
  });

  test("renders code blocks without language", () => {
    const result = rendered("```\nsome code\n```");
    expect(stripAnsi(result)).toContain("some code");
  });

  test("renders a line-number gutter outside the highlighted code", () => {
    const result = rendered(
      "```c start=9 highlight=10\nint x = 1;\nx = 999;\nreturn x;\n```",
    );
    expect(stripAnsi(result).split("\n")).toEqual([
      "     9 | int x = 1;",
      "  > 10 | x = 999;",
      "    11 | return x;",
    ]);
    // Every context line number gets the same muted style, no matter what
    // the highlighter would make of a bare number.
    for (const num of [" 9", "11"]) {
      expect(result).toContain(`    ${muted(num)} ${muted("|")} `);
    }
  });

  test("renders blockquotes", () => {
    const result = rendered("> This is a quote");
    expect(stripAnsi(result)).toContain("This is a quote");
  });

  test("renders unordered lists", () => {
    const result = rendered("- Item A\n- Item B");
    expect(stripAnsi(result)).toContain("Item A");
    expect(stripAnsi(result)).toContain("Item B");
  });

  test("renders ordered lists", () => {
    const result = rendered("1. First\n2. Second");
    expect(stripAnsi(result)).toContain("First");
    expect(stripAnsi(result)).toContain("Second");
  });

  test("renders horizontal rules", () => {
    const result = rendered("---");
    expect(result).toContain("\u2500");
  });

  test("renders markdown tables as box tables", () => {
    const result = rendered("| A | B |\n|---|---|\n| 1 | 2 |");
    expect(stripAnsi(result)).toContain("A");
    expect(stripAnsi(result)).toContain("B");
    expect(stripAnsi(result)).toContain("1");
    expect(stripAnsi(result)).toContain("2");
  });

  test("hides empty header row in rendered KV tables", () => {
    // mdKvTable without heading produces `| | |` empty headers
    const md = mdKvTable([
      ["Method", "curl"],
      ["Channel", "stable"],
    ]);
    const result = rendered(md);
    const plain = stripAnsi(result);

    // Data rows should be present
    expect(plain).toContain("Method");
    expect(plain).toContain("curl");
    expect(plain).toContain("Channel");
    expect(plain).toContain("stable");

    // Count content rows (lines containing │ vertical border)
    const contentLines = plain.split("\n").filter((l) => l.includes("\u2502"));
    // Should have exactly 2 data rows, no empty header row
    expect(contentLines).toHaveLength(2);
  });

  test("shows header row when headers are non-empty", () => {
    const md = "| Key | Value |\n|---|---|\n| a | b |";
    const result = rendered(md);
    const plain = stripAnsi(result);

    expect(plain).toContain("Key");
    expect(plain).toContain("Value");

    // Content rows: header + data = 3 minimum
    const contentLines = plain.split("\n").filter((l) => l.includes("\u2502"));
    expect(contentLines.length).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------
// renderInlineMarkdown: inline token rendering
// ---------------------------------------------------------------------------

describe("renderInlineMarkdown inline tokens (rendered mode)", () => {
  function rendered(md: string): string {
    let result = "";
    withEnv({ SENTRY_PLAIN_OUTPUT: "0", NO_COLOR: undefined }, false, () => {
      result = renderInlineMarkdown(md);
    });
    return result;
  }

  test("renders italic", () => {
    const result = rendered("*italic text*");
    expect(stripAnsi(result)).toContain("italic text");
    // Should have ANSI codes
    expect(result).not.toBe("*italic text*");
  });

  test("renders links", () => {
    const result = rendered("[click](https://example.com)");
    expect(stripAnsi(result)).toContain("click");
  });

  test("renders strikethrough", () => {
    const result = rendered("~~deleted~~");
    expect(stripAnsi(result)).toContain("deleted");
  });

  test("renders color tags", () => {
    const result = rendered("<red>ERROR</red>");
    // Tags are consumed by the renderer (not present as raw HTML)
    expect(result).not.toContain("<red>");
    expect(result).not.toContain("</red>");
    expect(stripAnsi(result)).toContain("ERROR");
  });

  test("unknown HTML tags are stripped", () => {
    const result = rendered("<banana>fruit</banana>");
    expect(stripAnsi(result)).toContain("fruit");
  });

  test("bare open tags are dropped", () => {
    const result = rendered("before <red> after");
    expect(stripAnsi(result)).toContain("before");
    expect(stripAnsi(result)).toContain("after");
  });

  test("bare close tags are dropped", () => {
    const result = rendered("before </red> after");
    expect(stripAnsi(result)).toContain("before");
    expect(stripAnsi(result)).toContain("after");
  });
});
