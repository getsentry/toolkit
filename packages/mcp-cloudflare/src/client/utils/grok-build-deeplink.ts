/**
 * Generates a Grok Build (formerly Cursor) deep link for MCP server installation.
 * Grok Build kept Cursor's `cursor://anysphere.cursor-deeplink` scheme and handler.
 * @param endpoint - The MCP endpoint URL (defaults to current origin + /mcp)
 * @returns The cursor:// deep link URL
 */
export function getGrokBuildDeepLink(endpoint?: string): string {
  const url = endpoint ?? new URL("/mcp", window.location.href).href;
  const config = btoa(JSON.stringify({ url }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=Sentry&config=${encodeURIComponent(config)}`;
}
