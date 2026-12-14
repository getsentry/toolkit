import type { ClientIdMetadataDocumentFetchedEvent } from "@cloudflare/workers-oauth-provider";
import * as Sentry from "@sentry/cloudflare";
import { logWarn } from "@sentry/mcp-core/telem/logging";
import { getUrlHost } from "../lib/html-utils";

/**
 * Ways a fetch of a Client ID Metadata Document differs from
 * draft-ietf-oauth-client-id-metadata-document-03. The provider accepts most
 * of them, so a stricter authorization server may reject clients it accepts.
 *
 * - `redirect_followed`: the fetch followed an HTTP redirect (§6 forbids it).
 * - `root_path`: the client ID URL path is `/` (§3 forbids it).
 * - `query_component`: the client ID URL has a query (§3: SHOULD NOT).
 * - `jwks_and_jwks_uri`: the document has both `jwks` and `jwks_uri` (§4.1).
 * - `empty_capability_intersection`: none of the document's `grant_types` or
 *   none of its `response_types` are supported here (§6: reject with
 *   `invalid_client`). The provider accepts it when both are empty.
 * - `non_json_content_type`: the response is not `application/json` or
 *   `application/*+json` (§4).
 * - `client_name_missing`: the document has no `client_name`. The spec allows
 *   this, but the provider rejects it.
 */
type ClientMetadataNonconformance =
  | "redirect_followed"
  | "root_path"
  | "query_component"
  | "jwks_and_jwks_uri"
  | "empty_capability_intersection"
  | "non_json_content_type"
  | "client_name_missing";

// Scrubber-safe key: no `auth` substring (see telemetry.ts).
const CLIENT_METADATA_NONCONFORMANCE_ATTRIBUTE =
  "app.client.cimd.nonconformance" as const;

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

function intersects(
  declared: unknown,
  fallback: string,
  supported: readonly string[],
): boolean {
  const values = Array.isArray(declared) ? declared : [fallback];
  return values.some(
    (value) => typeof value === "string" && supported.includes(value),
  );
}

/** Lists how a fetched metadata document breaks the CIMD draft. */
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

  // Not an object: the provider rejects the document anyway.
  if (
    typeof document !== "object" ||
    document === null ||
    Array.isArray(document)
  ) {
    return found;
  }
  const metadata = document as Record<string, unknown>;

  if ("jwks" in metadata && "jwks_uri" in metadata) {
    found.push("jwks_and_jwks_uri");
  }
  if (
    !intersects(
      metadata["grant_types"],
      "authorization_code",
      event.serverGrantTypes,
    ) ||
    !intersects(metadata["response_types"], "code", event.serverResponseTypes)
  ) {
    found.push("empty_capability_intersection");
  }
  if (
    typeof metadata["client_name"] !== "string" ||
    metadata["client_name"].trim() === ""
  ) {
    found.push("client_name_missing");
  }
  return found;
}

/**
 * Logs and counts each way a fetched metadata document breaks the CIMD draft,
 * one log and one metric per category, so they can be grouped by category
 * and client ID host. Counts are per fetch, not per client: cached documents
 * are not fetched again.
 */
export function reportClientMetadataNonconformances(
  event: ClientIdMetadataDocumentFetchedEvent,
): void {
  const clientIdHost = getUrlHost(event.metadataUrl);
  for (const nonconformance of findClientMetadataNonconformances(event)) {
    logWarn("OAuth client metadata does not conform to CIMD", {
      loggerScope: ["cloudflare", "oauth", "client-metadata"],
      extra: {
        clientIdHost,
        [CLIENT_METADATA_NONCONFORMANCE_ATTRIBUTE]: nonconformance,
      },
    });
    Sentry.metrics.count("app.oauth.cimd.nonconformance", 1, {
      attributes: {
        [CLIENT_METADATA_NONCONFORMANCE_ATTRIBUTE]: nonconformance,
      },
    });
  }
}
