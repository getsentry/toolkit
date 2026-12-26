import { describe, expect, test, vi } from "vitest";

const { fetchDocPage } = vi.hoisted(() => ({ fetchDocPage: vi.fn() }));

vi.mock("../sentry-docs/fetcher", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../sentry-docs/fetcher")>()),
  fetchDocPage,
}));

import { createFetchDocPageTool } from "../agent/tools";

/** Extract `content` from the tool result, treating validation errors as failures. */
async function runTool(input: { offset?: number; path: string }) {
  const tool = createFetchDocPageTool();
  const result = await tool.execute!(
    { ...input },
    {
      abortSignal: new AbortController().signal,
      messages: [],
      toolCallId: "c1",
    },
  );
  return result as {
    content?: string;
    error?: string;
    truncated?: boolean;
    url?: string;
  };
}

describe("fetch_doc_page truncation and offset", () => {
  test("returns full content without a truncation note when the page fits", async () => {
    fetchDocPage.mockResolvedValue("# Short page\n\nSome content.");

    const result = await runTool({ path: "/platforms/javascript/" });

    expect(result).toEqual({
      content: "# Short page\n\nSome content.",
      path: "/platforms/javascript",
      truncated: false,
      url: "https://docs.sentry.io/platforms/javascript/",
    });
    expect(result.content).not.toContain("truncated");
  });

  test("truncates a long page at the default offset and lists remaining headings with offsets", async () => {
    const head = "a".repeat(25_000);
    const markerOffset = head.length + 2; // "\n\n" after the filler
    const content = `${head}\n\n## Execute Tool Span\n\nUse gen_ai.tool.call.arguments.\n\n## More\n\ntail`;
    fetchDocPage.mockResolvedValue(content);

    const result = await runTool({ path: "/platforms/javascript/" });

    expect(result.truncated).toBe(true);
    expect(result.content).toContain(
      `[... truncated, ${content.length - 25_000} more chars ...]`,
    );
    expect(result.content).toContain(
      `- ## Execute Tool Span (offset ${markerOffset.toLocaleString("en-US")})`,
    );
    expect(result.content).toContain("- ## More (offset ");
    expect(result.content?.startsWith(head)).toBe(true);
  });

  test("returns the requested section cleanly when offset points into a later heading", async () => {
    const content =
      "# Intro\n\nstart".padEnd(30_000, " ") +
      "\n\n## Execute Tool Span\n\ngen_ai.tool.call.arguments holds the input.";
    fetchDocPage.mockResolvedValue(content);

    const headingOffset = content.indexOf("## Execute Tool Span");
    const result = await runTool({
      offset: headingOffset,
      path: "/platforms/javascript/",
    });

    expect(result.truncated).toBe(false);
    expect(result.content).toContain(
      "gen_ai.tool.call.arguments holds the input.",
    );
    expect(result.content).not.toContain("# Intro");
    expect(result.content).not.toContain("truncated");
  });

  test("returns empty content when the offset is past the end of the page", async () => {
    fetchDocPage.mockResolvedValue("# Short page");

    const result = await runTool({
      offset: 1_000_000,
      path: "/platforms/javascript/",
    });

    expect(result.content).toBe("");
    expect(result.truncated).toBe(false);
  });

  test("rejects a negative or non-integer offset with the Mastra validation error", async () => {
    const tool = createFetchDocPageTool();
    const result = (await tool.execute!(
      { offset: -5, path: "/x" },
      {
        abortSignal: new AbortController().signal,
        messages: [],
        toolCallId: "c1",
      },
    )) as { error: boolean; message: string };

    expect(result.error).toBe(true);
    expect(result.message).toContain("offset must be non-negative");
  });
});
