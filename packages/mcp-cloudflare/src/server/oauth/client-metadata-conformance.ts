import type { ClientIdMetadataDocumentFetchedEvent } from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { logWarn } from "@sentry/mcp-core/telem/logging";
import { getUrlHost } from "../lib/html-utils";

/**
 * Ways an accepted Client ID Metadata Document fetch differs from
 * draft-ietf-oauth-client-id-metadata-document-03, with the draft's
 * requirement level. An authorization server that follows the draft must
 * reject a `must` client and may reject a `should` client, so these clients
 * work here but may not elsewhere.
 *
 * - `redirect_followed` (must): the fetch followed an HTTP redirect (§6).
 * - `root_path` (must): the client ID URL path is `/` (§3).
 * - `jwks_and_jwks_uri` (must): the document has both `jwks` and `jwks_uri`
 *   (§4.1).
 * - `query_component` (should): the client ID URL has a query (§3).
 * - `non_json_content_type` (should): the response is not `application/json`
 *   or `application/*+json`. §4 expects JSON but sets no level for the
 *   header.
 */
const NONCONFORMANCE_REQUIREMENTS = {
  redirect_followed: "must",
  root_path: "must",
  jwks_and_jwks_uri: "must",
  query_component: "should",
  non_json_content_type: "should",
} as const satisfies Record<string, "must" | "should">;

type ClientMetadataNonconformance = keyof typeof NONCONFORMANCE_REQUIREMENTS;

// Scrubber-safe keys: no `auth` substring (see telemetry.ts).
const NONCONFORMANCE_ATTRIBUTE = "app.client.cimd.nonconformance" as const;
const REQUIREMENT_ATTRIBUTE = "app.client.cimd.requirement" as const;

// `application/json` or `application/*+json`, with optional parameters.
const JSON_CONTENT_TYPE = /^application\/(?:[\w.-]+\+)?json\s*(?:;|$)/i;

function wasRedirected(metadataUrl: string, response: Response): boolean {
  if (response.redirected) {
    return true;
  }
  // `response.url` is the final URL after redirects; it is empty for
  // responses that were not fetched.
  return response.url !== "" && response.url !== new URL(metadataUrl).href;
}

/** Lists how an accepted metadata document fetch differs from the CIMD draft. */
export function findClientMetadataNonconformances(
  event: ClientIdMetadataDocumentFetchedEvent,
): ClientMetadataNonconformance[] {
  const { metadataUrl, response, document } = event;
  const found: ClientMetadataNonconformance[] = [];
  const url = new URL(metadataUrl);

  if (wasRedirected(metadataUrl, response)) {
    found.push("redirect_followed");
  }
  if (url.pathname === "/") {
    found.push("root_path");
  }
  if (url.search !== "") {
    found.push("query_component");
  }

  if (!JSON_CONTENT_TYPE.test(response.headers.get("Content-Type") ?? "")) {
    found.push("non_json_content_type");
  }

  // The provider accepted the document, so it is a JSON object.
  const metadata = document as Record<string, unknown>;

  if ("jwks" in metadata && "jwks_uri" in metadata) {
    found.push("jwks_and_jwks_uri");
  }
  return found;
}

/**
 * Logs and counts each way an accepted metadata document fetch differs from
 * the CIMD draft, one log and one metric per category with its requirement
 * level, so they can be grouped by level, category, and client ID host.
 * Counts are per fetch, not per client: cached documents are not fetched
 * again.
 */
export function reportClientMetadataNonconformances(
  event: ClientIdMetadataDocumentFetchedEvent,
): void {
  const clientIdHost = getUrlHost(event.metadataUrl);
  for (const nonconformance of findClientMetadataNonconformances(event)) {
    const attributes = {
      [NONCONFORMANCE_ATTRIBUTE]: nonconformance,
      [REQUIREMENT_ATTRIBUTE]: NONCONFORMANCE_REQUIREMENTS[nonconformance],
    };
    logWarn("OAuth client metadata does not conform to CIMD", {
      loggerScope: ["cloudflare", "oauth", "client-metadata"],
      extra: { clientIdHost, ...attributes },
    });
    Sentry.metrics.count("app.oauth.cimd.nonconformance", 1, { attributes });
  }
}
