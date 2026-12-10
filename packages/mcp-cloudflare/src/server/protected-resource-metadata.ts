const PROTECTED_RESOURCE_METADATA_PREFIX =
  "/.well-known/oauth-protected-resource";

export function getProtectedResourceMetadata(
  requestUrl: URL,
  scopes: string[],
) {
  // RFC 9728 path-specific metadata must round-trip the exact protected
  // resource path and query.
  const resourcePath = requestUrl.pathname.replace(
    PROTECTED_RESOURCE_METADATA_PREFIX,
    "",
  );
  const resourceSuffix = `${resourcePath}${requestUrl.search}`;

  return {
    resource: `${requestUrl.origin}${resourceSuffix}`,
    authorization_servers: [requestUrl.origin],
    scopes_supported: scopes,
    bearer_methods_supported: ["header"],
  };
}

export function createProtectedResourceMetadataResponse(
  requestUrl: URL,
  scopes: string[],
): Response {
  return new Response(
    JSON.stringify(getProtectedResourceMetadata(requestUrl, scopes)),
    {
      headers: { "Content-Type": "application/json" },
    },
  );
}
