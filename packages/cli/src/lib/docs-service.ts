import {
  DOCTREE_URL,
  type DocTreeNode,
  searchDocTree,
} from "@sentry/toolkit-core/docs-search";
import { isSaaSTrustOrigin } from "@sentry/toolkit-core/sentry-origin";
import { formatAuthHeader } from "./auth-header.js";
import { getUserAgent } from "./constants.js";
import { customFetch } from "./custom-ca.js";
import { refreshToken } from "./db/auth.js";
import type { InferOutput } from "valibot";
import type {
  DocsListOutputSchema,
  DocsQueryOutputSchema,
} from "../output-schemas/docs.js";
import type { DocsProjectContext } from "./docs-context.js";
import { ApiError, CliError, EXIT, HostScopeError } from "./errors.js";
import { fetchPublicWithCache } from "./response-cache.js";
import { compilePattern } from "./scan/regex.js";
import { getActiveTokenHost } from "./token-host.js";

/** The hosted docs service, which only accepts sentry.io credentials. */
const DOCS_SERVICE_URL = "https://sentry-init-agent.getsentry.workers.dev";

const DOCS_REQUEST_TIMEOUT_MS = 120_000;

/** Covers the first download, about 6 MB. */
const DOCTREE_TIMEOUT_MS = 30_000;

/**
 * Refuse to send a self-hosted token to the docs service, which validates
 * bearers against sentry.io.
 *
 * @throws {HostScopeError} When the active token belongs to a non-SaaS host.
 */
function assertDocsServiceAcceptsTokenHost(): void {
  const tokenHost = getActiveTokenHost();
  if (tokenHost && !isSaaSTrustOrigin(tokenHost)) {
    throw new HostScopeError(
      "Hosted Sentry docs service",
      "https://sentry.io",
      tokenHost,
    );
  }
}

/** The `Authorization` header for a docs service call. */
async function docsAuthorization(): Promise<string> {
  assertDocsServiceAcceptsTokenHost();
  const { token } = await refreshToken();
  return formatAuthHeader(token);
}

export type DocsQueryResponse = Omit<
  InferOutput<typeof DocsQueryOutputSchema>,
  "detectedContext"
>;

export type DocsListResponse = InferOutput<typeof DocsListOutputSchema>;

async function postDocs<T>(
  path: "/api/docs/query",
  body: unknown,
  authorization: string,
): Promise<T> {
  const response = await customFetch(`${DOCS_SERVICE_URL}${path}`, {
    body: JSON.stringify(body),
    headers: {
      Authorization: authorization,
      "Content-Type": "application/json",
    },
    method: "POST",
    signal: AbortSignal.timeout(DOCS_REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    let detail = text;
    let parsed: { code?: unknown; error?: unknown } | undefined;
    // oxlint-disable-next-line sentry-cli/no-silent-catch -- grandfathered silent catch — see #1531; drain by adding log.debug()/log.warn() or re-throwing.
    try {
      parsed = JSON.parse(text) as { code?: unknown; error?: unknown };
    } catch {
      // Keep the compact plain-text response as the detail.
    }
    if (parsed?.code === "DOCS_UNGROUNDED") {
      throw new CliError(
        "Could not produce a verified documentation answer.\n" +
          "  Try rephrasing the question so it can be answered from current Sentry documentation.",
        EXIT.API,
      );
    }
    if (parsed?.code === "DOCS_MODEL_UNAVAILABLE") {
      throw new CliError(
        "Sentry Docs AI is temporarily unavailable in this region. Please try again later.",
        EXIT.API,
      );
    }
    if (typeof parsed?.error === "string") {
      detail = parsed.error;
    }
    throw new ApiError(
      "Docs service request failed",
      response.status,
      detail,
      path,
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError(
      "Docs service returned invalid JSON",
      response.status,
      undefined,
      path,
    );
  }
}

export async function queryDocs(
  query: string,
  context: DocsProjectContext,
): Promise<DocsQueryResponse> {
  return await postDocs(
    "/api/docs/query",
    { context, query },
    await docsAuthorization(),
  );
}

/**
 * Fetch docs.sentry.io's page index through the response cache. The site asks
 * for revalidation on every read, so a repeat search costs one 304, and the
 * cached copy stands in when the site can't be reached.
 */
async function fetchDoctree(): Promise<DocTreeNode> {
  const response = await fetchPublicWithCache(
    DOCTREE_URL,
    async (headers) =>
      await customFetch(DOCTREE_URL, {
        headers: { "User-Agent": getUserAgent(), ...headers },
        signal: AbortSignal.timeout(DOCTREE_TIMEOUT_MS),
      }),
  );
  if (!response.ok) {
    throw new ApiError(
      "Could not fetch the Sentry docs index",
      response.status,
      undefined,
      DOCTREE_URL,
    );
  }
  return (await response.json()) as DocTreeNode;
}

/**
 * Search the docs index on this machine, without a login.
 *
 * @param patterns - Only pages whose title or URL path matches one of these
 * @throws {ValidationError} When a pattern is not a valid regular expression
 */
export async function listDocs(
  query: string,
  limit: number,
  patterns: readonly string[] = [],
): Promise<DocsListResponse> {
  const regexes = patterns.map((pattern) =>
    compilePattern(pattern, { caseSensitive: false }),
  );
  const filter =
    regexes.length > 0
      ? (page: { title: string; path: string }) =>
          regexes.some(
            (regex) => regex.test(page.path) || regex.test(page.title),
          )
      : undefined;
  return { results: searchDocTree(await fetchDoctree(), query, limit, filter) };
}
