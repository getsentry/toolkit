import { getUrlHost } from "./html-utils";
import { isLoopbackUri } from "./redirect-uri";

/**
 * Where the consent page can say an OAuth client sends the authorization code.
 *
 * The client's name, links, and logo are claims it makes about itself during
 * dynamic registration or in its metadata document, so they never decide this.
 * The redirect URI does: it is where Sentry access ends up after approval.
 *
 * - `known`: an exact redirect URI that a well-known MCP client publishes, or
 *   this server's own chat client. Whoever registered the client, the code can
 *   only reach that vendor.
 * - `local`: a loopback or private-use scheme redirect. The code stays on the
 *   user's device, so a remote attacker cannot receive it.
 * - `unverified`: any other redirect, which an unknown party can control.
 */
export type ClientProvenance =
  | { kind: "known"; name: string; redirectHost: string }
  | { kind: "local" }
  | { kind: "unverified"; redirectHost: string; nameMentionsSentry: boolean };

/**
 * Redirect URIs that MCP clients publish for their hosted apps. Matched as
 * exact strings, so a query or extra path segment on the same host, such as a
 * forwarding parameter, is not known.
 *
 * Sources:
 * - Claude: https://claude.com/docs/connectors/building/authentication
 * - ChatGPT: https://developers.openai.com/plugins/build/auth
 * - VS Code: https://code.visualstudio.com/api/extension-guides/ai/mcp
 */
const KNOWN_REDIRECT_URIS: Readonly<Record<string, string>> = {
  "https://claude.ai/api/mcp/auth_callback": "Claude",
  "https://chatgpt.com/connector_platform_oauth_redirect": "ChatGPT",
  "https://vscode.dev/redirect": "Visual Studio Code",
};

/** The callback of this server's own chat client (`routes/chat-oauth.ts`). */
const OWN_CHAT_CALLBACK_PATH = "/api/auth/callback";

/**
 * Classifies the redirect URI that this authorization request selected.
 *
 * @param redirectUri - The validated redirect URI of the request, or null when
 *   it cannot be determined.
 * @param clientName - The client's self-declared name.
 * @param serverOrigin - The origin of this server, such as
 *   `https://mcp.sentry.dev`.
 */
export function resolveClientProvenance({
  redirectUri,
  clientName,
  serverOrigin,
}: {
  redirectUri: string | null;
  clientName: string | undefined;
  serverOrigin: string;
}): ClientProvenance {
  if (!redirectUri) {
    return unverified("", clientName);
  }

  const knownName = Object.hasOwn(KNOWN_REDIRECT_URIS, redirectUri)
    ? KNOWN_REDIRECT_URIS[redirectUri]
    : undefined;
  if (knownName) {
    return {
      kind: "known",
      name: knownName,
      redirectHost: getUrlHost(redirectUri),
    };
  }

  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return unverified("", clientName);
  }

  if (redirectUri === `${serverOrigin}${OWN_CHAT_CALLBACK_PATH}`) {
    return { kind: "known", name: "Sentry MCP", redirectHost: url.host };
  }

  if (isLoopbackUri(redirectUri)) {
    return { kind: "local" };
  }

  // RFC 8252 private-use schemes such as `cursor://`: only an app installed on
  // this device can receive the code.
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { kind: "local" };
  }

  return unverified(url.host, clientName);
}

function unverified(
  redirectHost: string,
  clientName: string | undefined,
): ClientProvenance {
  return {
    kind: "unverified",
    redirectHost,
    nameMentionsSentry: nameMentionsSentry(clientName),
  };
}

/**
 * Whether a self-declared client name claims to be Sentry. NFKC folds
 * full-width and other compatibility forms, and removing everything but
 * letters catches spacing and punctuation such as "S.e.n.t.r.y".
 */
function nameMentionsSentry(name: string | undefined): boolean {
  if (!name) return false;
  const folded = name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  return folded.includes("sentry");
}
