import { isSaaSTrustOrigin } from "@sentry/toolkit-core/sentry-origin";
import { getLoginCommand } from "./app-identity.js";
import { formatAuthHeader } from "./auth-header.js";
import { customFetch } from "./custom-ca.js";
import { refreshToken } from "./db/auth.js";
import type { InferOutput } from "valibot";
import type {
  DocsListOutputSchema,
  DocsQueryOutputSchema,
} from "../output-schemas/docs.js";
import type { DocsProjectContext } from "./docs-context.js";
import {
  ApiError,
  AuthError,
  CliError,
  EXIT,
  HostScopeError,
} from "./errors.js";
import { getActiveTokenHost } from "./token-host.js";

/** The hosted docs service, which only accepts sentry.io credentials. */
const DOCS_SERVICE_URL = "https://sentry-init-agent.getsentry.workers.dev";

const DOCS_REQUEST_TIMEOUT_MS = 120_000;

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

/** The `Authorization` header for a docs service call that needs a login. */
async function requiredAuthorization(): Promise<string> {
  assertDocsServiceAcceptsTokenHost();
  const { token } = await refreshToken();
  return formatAuthHeader(token);
}

/**
 * The `Authorization` header for a docs service call that also works
 * anonymously, or `undefined` to call it without one. A self-hosted token is
 * never sent, and a missing or unusable login falls back to anonymous.
 */
async function optionalAuthorization(): Promise<string | undefined> {
  const tokenHost = getActiveTokenHost();
  if (tokenHost && !isSaaSTrustOrigin(tokenHost)) {
    return;
  }
  try {
    const { token } = await refreshToken();
    return formatAuthHeader(token);
  } catch (error) {
    if (error instanceof AuthError) {
      return;
    }
    throw error;
  }
}

export type DocsQueryResponse = Omit<
  InferOutput<typeof DocsQueryOutputSchema>,
  "detectedContext"
>;

export type DocsListResponse = InferOutput<typeof DocsListOutputSchema>;

async function postDocs<T>(
  path: "/api/docs/query" | "/api/docs/list",
  body: unknown,
  authorization: string | undefined,
): Promise<T> {
  const response = await customFetch(`${DOCS_SERVICE_URL}${path}`, {
    body: JSON.stringify(body),
    headers: {
      ...(authorization ? { Authorization: authorization } : {}),
      "Content-Type": "application/json",
    },
    method: "POST",
    signal: AbortSignal.timeout(DOCS_REQUEST_TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    if (response.status === 429 && !authorization) {
      throw new CliError(
        "Anonymous docs search is rate limited. Try again in a minute,\n" +
          `  or run '${getLoginCommand()}' for a higher limit.`,
        EXIT.API,
      );
    }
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
    await requiredAuthorization(),
  );
}

/** Search the docs index. Works without a login, at a lower rate limit. */
export async function listDocs(
  query: string,
  limit: number,
): Promise<DocsListResponse> {
  return await postDocs(
    "/api/docs/list",
    { limit, query },
    await optionalAuthorization(),
  );
}
