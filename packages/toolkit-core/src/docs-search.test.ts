import { describe, expect, test } from "vitest";
import {
  buildDocsUrl,
  MAX_SEARCH_TERMS,
  normalizeDocPath,
  searchDocTree,
} from "./docs-search";

describe("normalizeDocPath", () => {
  test.each([
    ["/platforms/javascript/", "/platforms/javascript"],
    ["/platforms/javascript", "/platforms/javascript"],
    ["platforms/javascript", "/platforms/javascript"],
    ["https://docs.sentry.io/platforms/javascript/", "/platforms/javascript"],
    ["/platforms/javascript/.md", "/platforms/javascript"],
    ["https://docs.sentry.io", "/"],
    ["https://docs.sentry.io/", "/"],
  ])("normalizes supported docs input %s", (input, expected) => {
    expect(normalizeDocPath(input)).toBe(expected);
  });

  test.each([
    "https://docs.sentry.io.example.com/platforms/javascript",
    "https://docs.sentry.io@example.com/platforms/javascript",
  ])("does not strip the docs prefix from a different origin: %s", (input) => {
    expect(normalizeDocPath(input)).toBe(`/${input}`);
  });
});

describe("normalizeDocPath query strings and fragments", () => {
  test.each([
    [
      "https://docs.sentry.io/platforms/javascript/#tracing",
      "/platforms/javascript",
    ],
    [
      "https://docs.sentry.io/platforms/javascript/?platform=node",
      "/platforms/javascript",
    ],
    [
      "https://docs.sentry.io/platforms/javascript?platform=node#tracing",
      "/platforms/javascript",
    ],
    ["/platforms/javascript/#tracing", "/platforms/javascript"],
    ["platforms/javascript?x=1", "/platforms/javascript"],
    ["/platforms/javascript.md#tracing", "/platforms/javascript"],
    ["https://docs.sentry.io?x=1", "/"],
    ["https://docs.sentry.io#top", "/"],
  ])("drops the query string and fragment from %s", (input, expected) => {
    expect(normalizeDocPath(input)).toBe(expected);
  });

  test("keeps the exact-origin boundary when a query string is present", () => {
    expect(normalizeDocPath("https://docs.sentry.io.example.com/a?x=1")).toBe(
      "/https://docs.sentry.io.example.com/a",
    );
  });
});

describe("buildDocsUrl query strings and fragments", () => {
  test("builds the canonical citation URL without the query string and fragment", () => {
    expect(
      buildDocsUrl(
        "https://docs.sentry.io/platforms/javascript/?platform=node#tracing",
      ),
    ).toBe("https://docs.sentry.io/platforms/javascript/");
  });
});

describe("searchDocTree", () => {
  test("bounds token scoring for long natural-language questions", () => {
    expect(MAX_SEARCH_TERMS).toBeLessThanOrEqual(24);
  });

  test("ranks matching visible pages and returns canonical docs URLs", () => {
    const results = searchDocTree(
      {
        children: [
          {
            frontmatter: {
              description: "Set up Sentry for Next.js applications.",
              title: "Next.js",
            },
            path: "/platforms/javascript/guides/nextjs/",
          },
          {
            frontmatter: {
              description: "Configure Next.js tracing.",
              title: "Tracing",
            },
            path: "/platforms/javascript/guides/nextjs/tracing/",
          },
          {
            frontmatter: { sidebar_hidden: true, title: "Hidden" },
            path: "/internal/nextjs/",
          },
        ],
        path: "/",
      },
      "nextjs",
      1,
    );

    expect(results).toEqual([
      {
        description: "Set up Sentry for Next.js applications.",
        title: "Next.js",
        url: "https://docs.sentry.io/platforms/javascript/guides/nextjs/",
      },
    ]);
  });

  test("breaks equal-score ties by path", () => {
    const results = searchDocTree(
      {
        children: [
          { frontmatter: { title: "Tracing" }, path: "/z/tracing/" },
          { frontmatter: { title: "Tracing" }, path: "/a/tracing/" },
        ],
        path: "/",
      },
      "tracing",
      2,
    );

    expect(results.map((result) => result.url)).toEqual([
      "https://docs.sentry.io/a/tracing/",
      "https://docs.sentry.io/z/tracing/",
    ]);
  });

  test("finds relevant pages for a natural-language docs question", () => {
    const results = searchDocTree(
      {
        children: [
          {
            frontmatter: {
              description: "Set up Sentry for Next.js applications.",
              title: "Next.js",
            },
            path: "/platforms/javascript/guides/nextjs/",
          },
          {
            frontmatter: {
              description: "Configure tracing in your Next.js app.",
              title: "Tracing",
            },
            path: "/platforms/javascript/guides/nextjs/tracing/",
          },
        ],
        path: "/",
      },
      "How do I configure Next.js tracing?",
      1,
    );

    expect(results).toEqual([
      {
        description: "Configure tracing in your Next.js app.",
        title: "Tracing",
        url: "https://docs.sentry.io/platforms/javascript/guides/nextjs/tracing/",
      },
    ]);
  });

  test.each([
    ["go opentelemetry", "/platforms/go/tracing/opentelemetry/"],
    ["next.js tracing", "/platforms/javascript/guides/nextjs/tracing/"],
  ])("ranks the platform's own page first for %s", (query, expected) => {
    const page = (path: string, title: string, description?: string) => ({
      path,
      frontmatter: { title, ...(description ? { description } : {}) },
    });
    const root = {
      path: "/",
      children: [
        page("platforms/python/integrations/django/", "Django OpenTelemetry"),
        page("platforms/go/tracing/opentelemetry/", "OpenTelemetry"),
        page("platforms/javascript/tracing/", "Tracing"),
        page("platforms/javascript/guides/nextjs/", "Next.js", "Setup"),
        page("platforms/javascript/guides/nextjs/tracing/", "Set Up Tracing"),
        page(
          "platforms/javascript/guides/nextjs/tracing/troubleshooting/",
          "Tracing Troubleshooting",
          "Troubleshoot your tracing setup.",
        ),
      ],
    };

    expect(searchDocTree(root, query, 1)[0]?.url).toBe(
      `https://docs.sentry.io${expected}`,
    );
  });

  test("filters pages by path and title, with or without a query", () => {
    const root = {
      path: "/",
      children: [
        { path: "b/", frontmatter: { title: "Tracing" } },
        { path: "a/", frontmatter: { title: "Tracing" } },
        { path: "c/", frontmatter: { title: "Logs" } },
      ],
    };
    const notB = (page: { path: string }) => page.path !== "/b";

    expect(
      searchDocTree(root, "tracing", 8, notB).map((hit) => hit.url),
    ).toEqual(["https://docs.sentry.io/a/"]);
    expect(searchDocTree(root, "", 8, notB).map((hit) => hit.url)).toEqual([
      "https://docs.sentry.io/",
      "https://docs.sentry.io/a/",
      "https://docs.sentry.io/c/",
    ]);
  });
});
