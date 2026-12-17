import { setAttributes, setTags } from "@sentry/core";
import { z } from "zod";
import { ApiError } from "../../api-client/index";
import { UserInputError } from "../../errors";
import { fetchWithTimeout } from "../../internal/fetch-utils";
import { defineTool } from "../../internal/tool-helpers/define";
import { getUserAgent } from "../../version";

const DOC_NOT_FOUND_MESSAGE =
  "Documentation not found at this path. The page may have been moved or removed. Use `search_docs()` to find the current path, and pass the `path` from its results exactly. If `search_docs()` returned this path, that result is out of date: try a different result instead of this path again.";

// docs.sentry.io answers unknown paths with 200 and a "Page Not Found" page,
// marked with this header.
const NOT_FOUND_HEADER = "x-sentry-docs-not-found";

const DOCS_BASE_URL = "https://docs.sentry.io";
// Hosts with no markdown pages, only an llms.txt index at the root.
const LLMS_TXT_HOSTS = ["mcp.sentry.dev"];
// Hosts that serve each page as markdown at <path>.md, plus LLMS_TXT_HOSTS.
// Not all of *.sentry.dev: Vercel preview deployments of unreviewed branches
// live there too.
const ALLOWED_HOSTS = [
  "docs.sentry.io",
  "develop.sentry.io",
  "cli.sentry.dev",
  ...LLMS_TXT_HOSTS,
];
const MAX_REDIRECTS = 5;

/**
 * Resolve a docs path or page URL to the markdown URL of that page.
 *
 * Accepts `/path.md`, `/path/`, `/path`, or an https URL on an allowed host,
 * with or without a query or fragment. A page path maps to `<path>.md`, so
 * `/platforms/javascript/` becomes `/platforms/javascript.md` and `/`
 * becomes `/index.md`. On an llms.txt-only host, the root maps to `/llms.txt`.
 * Returns null for anything outside the allowlist, and for other paths on an
 * llms.txt-only host.
 */
export function resolveDocUrl(
  input: string,
  base: string | URL = DOCS_BASE_URL,
): URL | null {
  let url: URL;
  try {
    url = new URL(input, base);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    !ALLOWED_HOSTS.includes(url.hostname)
  ) {
    return null;
  }
  url.search = "";
  url.hash = "";
  if (LLMS_TXT_HOSTS.includes(url.hostname)) {
    if (!["/", "/llms.txt"].includes(url.pathname)) {
      return null;
    }
    url.pathname = "/llms.txt";
    return url;
  }
  const pagePath = url.pathname.replace(/\/+$/, "") || "/index";
  url.pathname = pagePath.endsWith(".md") ? pagePath : `${pagePath}.md`;
  return url;
}

export default defineTool({
  name: "get_doc",
  title: "Get Sentry Doc",
  skills: ["inspect", "docs"], // Docs is retained for legacy docs-only grants.
  requiredScopes: [],
  description:
    "Fetch the full markdown content of a Sentry documentation page.",
  inputSchema: {
    path: z
      .string()
      .trim()
      .refine((path) => resolveDocUrl(path) !== null, {
        error: `Invalid documentation path. Use a docs path or an https URL on: ${ALLOWED_HOSTS.join(", ")}`,
      })
      .describe(
        "Docs page path from search_docs, or a full docs.sentry.io page URL.",
      ),
  },
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    openWorldHint: true,
  },
  async handler(params, context) {
    const docContext = { "doc.path": params.path };
    setTags(docContext);
    setAttributes(docContext);

    let docUrl = resolveDocUrl(params.path);
    if (!docUrl) {
      // The input schema rejects these paths; never fetch off the allowlist.
      throw new Error(
        `get_doc received a path off the allowlist: ${params.path}`,
      );
    }

    // Follow redirects by hand so each hop stays on the allowlist. A redirect
    // off the allowed hosts is reported as a missing page.
    let response: Response;
    for (let redirects = 0; ; redirects++) {
      // oxlint-disable-next-line no-await-in-loop -- follows redirects one hop at a time so each hop is checked against the allowlist
      response = await fetchWithTimeout(
        docUrl,
        {
          headers: {
            Accept: "text/plain, text/markdown",
            "User-Agent": getUserAgent(),
          },
          redirect: "manual",
          ...(context.signal ? { signal: context.signal } : {}),
        },
        15000, // 15 second timeout
      );
      const location =
        response.status >= 300 && response.status < 400
          ? response.headers.get("location")
          : null;
      if (!location) {
        break;
      }
      const nextUrl = resolveDocUrl(location, docUrl);
      if (!nextUrl) {
        throw new UserInputError(
          `This documentation page redirects to ${location}, outside the docs sites that get_doc can read. Do not retry this path.`,
        );
      }
      if (redirects >= MAX_REDIRECTS) {
        throw new UserInputError(DOC_NOT_FOUND_MESSAGE);
      }
      docUrl = nextUrl;
    }

    if (response.status === 404 || response.headers.has(NOT_FOUND_HEADER)) {
      throw new UserInputError(DOC_NOT_FOUND_MESSAGE);
    }

    if (!response.ok) {
      throw new ApiError(
        `Failed to fetch documentation: ${response.statusText}`,
        response.status,
      );
    }

    const content = await response.text();

    let output = `# Documentation Content\n\n`;
    output += `**URL**: ${docUrl}\n\n`;

    // Check if we got HTML instead of markdown (wrong path format)
    if (
      content.trim().startsWith("<!DOCTYPE") ||
      content.trim().startsWith("<html")
    ) {
      output += `> **Error**: Received HTML instead of markdown. The path may be incorrect.\n\n`;
      output += `Use \`search_docs()\` to find the current path.\n`;
      return output;
    }

    // Add the markdown content
    output += "---\n\n";
    output += content;
    output += "\n\n---\n\n";

    output += "## Using this documentation\n\n";
    output +=
      "- This is the raw markdown content from Sentry's documentation\n";
    output +=
      "- Code examples and configuration snippets can be copied directly\n";
    output +=
      "- Links in the documentation are relative to https://docs.sentry.io\n";
    output +=
      "- For more related topics, use `search_docs()` to find additional pages\n";

    return output;
  },
});
