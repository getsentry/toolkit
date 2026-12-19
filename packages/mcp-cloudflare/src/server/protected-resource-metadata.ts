import { SCOPES } from "../constants";
import { canonicalMcpResource } from "./oauth/resource";

const PROTECTED_RESOURCE_METADATA_PREFIX =
  "/.well-known/oauth-protected-resource";

/**
 * RFC 9728 path-specific metadata for an MCP URL. `resource` is the canonical
 * MCP URL for the path (see `canonicalMcpResource`) plus the query of the URL
 * the client dials, which the challenge carries over: some clients, such as
 * VS Code, require `resource` to equal their configured URL exactly
 * (RFC 9728 §3.3), query included. `toProviderResource` maps it to the
 * provider's one resource before the authorization server sees it. Returns
 * undefined for a path that is not an MCP URL.
 */
export function getProtectedResourceMetadata(requestUrl: URL) {
  const resource = canonicalMcpResource(
    requestUrl.origin,
    requestUrl.pathname.replace(PROTECTED_RESOURCE_METADATA_PREFIX, ""),
  );
  if (!resource) {
    return undefined;
  }

  return {
    resource: `${resource}${requestUrl.search}`,
    authorization_servers: [requestUrl.origin],
    scopes_supported: Object.keys(SCOPES),
    bearer_methods_supported: ["header"],
  };
}

export function createProtectedResourceMetadataResponse(
  requestUrl: URL,
): Response {
  const metadata = getProtectedResourceMetadata(requestUrl);
  if (!metadata) {
    return new Response("Not Found", { status: 404 });
  }
  return new Response(JSON.stringify(metadata), {
    headers: { "Content-Type": "application/json" },
  });
}
