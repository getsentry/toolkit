import { validateResourceParameter } from "./helpers";

const MCP_RESOURCE_PATH = /^\/mcp(?:\/[^/]+){0,2}$/;

/**
 * The canonical RFC 8707 resource for an MCP path: the origin plus
 * `/mcp`, `/mcp/<org>`, or `/mcp/<org>/<project>`, with no query or trailing
 * slash. Path-specific metadata names it, so clients send it as `resource`
 * and the org/project scope of the URL reaches the authorization callback.
 */
export function canonicalMcpResource(
  origin: string,
  pathname: string,
): string | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/$/, "") : pathname;
  return MCP_RESOURCE_PATH.test(path) ? `${origin}${path}` : undefined;
}

/**
 * The one protected resource the OAuth provider binds grants and tokens to.
 * It covers every `/mcp/...` path. The org/project scope of a URL is not
 * part of the token audience; it is stored in the grant props and enforced
 * by the MCP handler, so a token for a scoped URL never works on a broader
 * one.
 */
export function getProviderResource(origin: string): string {
  return `${origin}/mcp`;
}

/**
 * The value to hand the OAuth provider for a client's `resource` indicator:
 * the provider resource when the indicator names any MCP URL on this server,
 * in any of the forms clients send (with the query of the URL they dial, a
 * trailing slash, an org/project path, or the bare origin from metadata
 * cached before path-specific metadata existed). Anything else is returned
 * unchanged so the provider rejects it with `invalid_target`.
 */
export function toProviderResource(value: string, requestUrl: URL): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return value;
  }
  const originOnly =
    parsed.origin === requestUrl.origin &&
    parsed.pathname === "/" &&
    !value.includes("#");
  if (
    originOnly ||
    (validateResourceParameter(value, requestUrl.href) &&
      canonicalMcpResource(requestUrl.origin, parsed.pathname))
  ) {
    return getProviderResource(requestUrl.origin);
  }
  return value;
}

/**
 * Rewrites the `resource` indicators of an authorization request (query) or
 * a token request (form body) to the provider resource. Returns the request
 * unchanged when there is nothing to rewrite.
 */
export async function withProviderResource(request: Request): Promise<Request> {
  const url = new URL(request.url);

  if (request.method === "GET") {
    const indicators = url.searchParams.getAll("resource");
    if (indicators.length === 0) {
      return request;
    }
    url.searchParams.delete("resource");
    for (const indicator of indicators) {
      url.searchParams.append("resource", toProviderResource(indicator, url));
    }
    return new Request(url, request);
  }

  const contentType = request.headers.get("Content-Type") ?? "";
  if (
    request.method !== "POST" ||
    !contentType.includes("application/x-www-form-urlencoded")
  ) {
    return request;
  }
  const body = new URLSearchParams(await request.clone().text());
  const indicators = body.getAll("resource");
  if (indicators.length === 0) {
    return request;
  }
  body.delete("resource");
  for (const indicator of indicators) {
    body.append("resource", toProviderResource(indicator, url));
  }
  const headers = new Headers(request.headers);
  headers.delete("Content-Length");
  return new Request(request.url, {
    method: request.method,
    headers,
    body: body.toString(),
  });
}

/**
 * The `resource` a token request (form body) names, as the client sent it.
 * Reads a clone, so the request stays readable.
 */
export async function readTokenRequestResource(
  request: Request,
): Promise<string | undefined> {
  const contentType = request.headers.get("Content-Type") ?? "";
  if (
    request.method !== "POST" ||
    !contentType.includes("application/x-www-form-urlencoded")
  ) {
    return undefined;
  }
  return (
    new URLSearchParams(await request.clone().text()).get("resource") ??
    undefined
  );
}
