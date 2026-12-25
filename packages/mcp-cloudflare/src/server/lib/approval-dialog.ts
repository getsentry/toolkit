import type { ClientInfo } from "@cloudflare/workers-oauth-provider";
import accessDefinitions from "@sentry/mcp-core/accessDefinitions";
import { logError, logIssue, logWarn } from "@sentry/mcp-core/telem/logging";
import {
  type OAuthState,
  signState,
  verifyAndParseState,
} from "../oauth/state";
import { z } from "zod";
import { getUrlHost, sanitizeHrefUrl, sanitizeHtml } from "./html-utils";

const COOKIE_NAME = "mcp-approved-clients";
// Keeps its pre-rename name so browsers keep the access they remembered.
export const ACCESS_PREFERENCES_COOKIE_NAME = "mcp-skill-preferences";
const ONE_YEAR_IN_SECONDS = 31536000;
const MAX_ACCESS_PREFERENCE_CLIENTS = 10;
// Hosted OAuth approvals only mint active access. Deprecated access may still
// work for existing grants or explicit stdio use, but not through this form.
const APPROVABLE_ACCESS = accessDefinitions.filter(
  (access) => !access.deprecated,
);
const APPROVABLE_ACCESS_IDS = new Set(
  APPROVABLE_ACCESS.map((access) => access.id),
);

type AccessPreferencesCookie = {
  clients: Array<[clientId: string, access: string[]]>;
};
/**
 * Imports a secret key string for HMAC-SHA256 signing.
 * @param secret - The raw secret key string.
 * @returns A promise resolving to the CryptoKey object.
 */
async function importKey(secret: string): Promise<CryptoKey> {
  if (!secret) {
    throw new Error(
      "COOKIE_SECRET is not defined. A secret key is required for signing cookies.",
    );
  }
  const enc = new TextEncoder();
  return await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false, // not extractable
    ["sign", "verify"], // key usages
  );
}

/**
 * Signs data using HMAC-SHA256.
 * @param key - The CryptoKey for signing.
 * @param data - The string data to sign.
 * @returns A promise resolving to the signature as a hex string.
 */
async function signData(key: CryptoKey, data: string): Promise<string> {
  const enc = new TextEncoder();
  const signatureBuffer = await crypto.subtle.sign(
    "HMAC",
    key,
    enc.encode(data),
  );
  // Convert ArrayBuffer to hex string
  return [...new Uint8Array(signatureBuffer)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Verifies an HMAC-SHA256 signature.
 * @param key - The CryptoKey for verification.
 * @param signatureHex - The signature to verify (hex string).
 * @param data - The original data that was signed.
 * @returns A promise resolving to true if the signature is valid, false otherwise.
 */
async function verifySignature(
  key: CryptoKey,
  signatureHex: string,
  data: string,
): Promise<boolean> {
  const enc = new TextEncoder();
  try {
    // Convert hex signature back to ArrayBuffer
    const hexPairs = signatureHex.match(/.{1,2}/g);
    if (!hexPairs) {
      // An empty signature can never match.
      return false;
    }
    const signatureBytes = new Uint8Array(
      hexPairs.map((byte) => Number.parseInt(byte, 16)),
    );
    return await crypto.subtle.verify(
      "HMAC",
      key,
      signatureBytes.buffer,
      enc.encode(data),
    );
  } catch (error) {
    logError(error, {
      loggerScope: ["cloudflare", "approval-dialog"],
      extra: {
        message: "Error verifying signature",
      },
    });
    return false;
  }
}

function getCookieValue(
  cookieHeader: string | null,
  cookieName: string,
): string | null {
  if (!cookieHeader) return null;

  const cookies = cookieHeader.split(";").map((c) => c.trim());
  const targetCookie = cookies.find((c) => c.startsWith(`${cookieName}=`));

  if (!targetCookie) return null;

  return targetCookie.substring(cookieName.length + 1);
}

async function getSignedCookiePayload(
  cookieHeader: string | null,
  cookieName: string,
  secret: string,
): Promise<string | null> {
  const cookieValue = getCookieValue(cookieHeader, cookieName);
  if (!cookieValue) return null;

  const [signatureHex, base64Payload, ...extraParts] = cookieValue.split(".");

  if (
    signatureHex === undefined ||
    base64Payload === undefined ||
    extraParts.length > 0
  ) {
    logWarn("Invalid signed cookie format", {
      loggerScope: ["cloudflare", "approval-dialog"],
      extra: { cookieName },
    });
    return null;
  }

  let payload: string;
  try {
    payload = atob(base64Payload);
  } catch {
    logWarn("Invalid signed cookie payload encoding", {
      loggerScope: ["cloudflare", "approval-dialog"],
      extra: { cookieName },
    });
    return null;
  }

  const key = await importKey(secret);
  const isValid = await verifySignature(key, signatureHex, payload);

  if (!isValid) {
    logWarn("Signed cookie signature verification failed", {
      loggerScope: ["cloudflare", "approval-dialog"],
      extra: { cookieName },
    });
    return null;
  }

  return payload;
}

async function createSignedCookieValue(
  payload: string,
  secret: string,
): Promise<string> {
  const key = await importKey(secret);
  const signature = await signData(key, payload);
  return `${signature}.${btoa(payload)}`;
}

/**
 * Parses the signed cookie and verifies its integrity.
 * @param cookieHeader - The value of the Cookie header from the request.
 * @param secret - The secret key used for signing.
 * @returns A promise resolving to the list of approved client IDs if the cookie is valid, otherwise null.
 */
async function getApprovedClientsFromCookie(
  cookieHeader: string | null,
  secret: string,
): Promise<string[] | null> {
  const payload = await getSignedCookiePayload(
    cookieHeader,
    COOKIE_NAME,
    secret,
  );
  if (!payload) return null;

  try {
    const parsed: unknown = JSON.parse(payload);
    if (!Array.isArray(parsed)) {
      logWarn("Approval cookie payload is not an array", {
        loggerScope: ["cloudflare", "approval-dialog"],
      });
      return null; // Payload isn't an array
    }
    // Ensure all elements are strings
    const approvedClients: unknown[] = parsed;
    if (
      !approvedClients.every((item): item is string => typeof item === "string")
    ) {
      logWarn("Approval cookie payload contains non-string elements", {
        loggerScope: ["cloudflare", "approval-dialog"],
      });
      return null;
    }
    return approvedClients;
  } catch (e) {
    logIssue(
      new Error(`Error parsing cookie payload: ${String(e)}`, { cause: e }),
    );
    return null; // JSON parsing failed
  }
}

function filterApprovableAccessIds(input: unknown): string[] {
  if (!Array.isArray(input)) return [];

  return [
    ...new Set(
      input.filter(
        (access): access is string =>
          typeof access === "string" && APPROVABLE_ACCESS_IDS.has(access),
      ),
    ),
  ];
}

/**
 * Parses the signed access preference cookie format and drops invalid entries.
 */
function parseAccessPreferencesPayload(
  payload: string,
): AccessPreferencesCookie | null {
  try {
    const parsed = JSON.parse(payload) as unknown;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as { clients?: unknown }).clients)
    ) {
      return null;
    }

    const clients: AccessPreferencesCookie["clients"] = [];
    for (const entry of (parsed as { clients: unknown[] }).clients) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        continue;
      }
      const pair: unknown[] = entry;
      const [clientId, access] = pair;
      if (typeof clientId !== "string" || !clientId) {
        continue;
      }
      const filteredAccess = filterApprovableAccessIds(access);
      if (filteredAccess.length === 0) {
        continue;
      }
      clients.push([clientId, filteredAccess]);
    }

    return { clients };
  } catch {
    return null;
  }
}

async function getAccessPreferencesFromCookie(
  cookieHeader: string | null,
  secret: string,
): Promise<AccessPreferencesCookie> {
  const payload = await getSignedCookiePayload(
    cookieHeader,
    ACCESS_PREFERENCES_COOKIE_NAME,
    secret,
  );
  if (!payload) return { clients: [] };

  return parseAccessPreferencesPayload(payload) ?? { clients: [] };
}

/**
 * Returns signed remembered access for preselecting the consent form only.
 */
export async function getRememberedAccessForClient(
  cookieHeader: string | null,
  clientId: string,
  cookieSecret: string,
): Promise<string[] | undefined> {
  if (!clientId) return undefined;

  const preferences = await getAccessPreferencesFromCookie(
    cookieHeader,
    cookieSecret,
  );
  const entry = preferences.clients.find(([id]) => id === clientId);

  return entry?.[1];
}

/**
 * Updates the access preference cookie as a newest-last, ten-client LRU.
 */
async function createAccessPreferencesSetCookie(
  request: Request,
  clientId: string,
  access: string[],
  cookieSecret: string,
): Promise<string> {
  const preferences = await getAccessPreferencesFromCookie(
    request.headers.get("Cookie"),
    cookieSecret,
  );
  const filteredAccess = filterApprovableAccessIds(access);
  const clients = preferences.clients.filter(([id]) => id !== clientId);

  if (filteredAccess.length > 0) {
    clients.push([clientId, filteredAccess]);
  }

  const payload = JSON.stringify({
    clients: clients.slice(-MAX_ACCESS_PREFERENCE_CLIENTS),
  } satisfies AccessPreferencesCookie);
  const cookieValue = await createSignedCookieValue(payload, cookieSecret);
  return `${ACCESS_PREFERENCES_COOKIE_NAME}=${cookieValue}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${ONE_YEAR_IN_SECONDS}`;
}

/**
 * Checks if a given client ID has already been approved by the user,
 * based on a signed cookie.
 *
 * @param request - The incoming Request object to read cookies from.
 * @param clientId - The OAuth client ID to check approval for.
 * @param cookieSecret - The secret key used to sign/verify the approval cookie.
 * @returns A promise resolving to true if the client ID is in the list of approved clients in a valid cookie, false otherwise.
 */
export async function clientIdAlreadyApproved(
  request: Request,
  clientId: string,
  cookieSecret: string,
): Promise<boolean> {
  if (!clientId) return false;
  const cookieHeader = request.headers.get("Cookie");
  const approvedClients = await getApprovedClientsFromCookie(
    cookieHeader,
    cookieSecret,
  );

  return approvedClients?.includes(clientId) ?? false;
}

/**
 * Configuration for the approval dialog
 */
export interface ApprovalDialogOptions {
  /**
   * Client information to display in the approval dialog
   */
  client: ClientInfo | null;
  /**
   * Server information to display in the approval dialog
   */
  server: {
    name: string;
    logo?: string;
    description?: string;
  };
  /**
   * Optional organization/project constraints applied to this session.
   */
  scope?: {
    organizationSlug: string;
    projectSlug: string | null;
  } | null;
  /**
   * The specific redirect URI selected for this authorization request.
   */
  redirectUri?: string | null;
  /**
   * Arbitrary state data to pass through the approval flow
   * Will be encoded in the form and returned when approval is complete
   */
  state: Record<string, unknown>;
  /**
   * HMAC secret key for signing state parameters
   */
  cookieSecret: string;
  /**
   * Access IDs to preselect. When omitted, all approvable access is selected.
   */
  // Undefined when no remembered access cookie exists.
  defaultAccess?: string[] | undefined;
}

/**
 * Encodes and signs arbitrary data to a HMAC-signed compact string.
 * @param data - The data to encode (will be stringified).
 * @param secret - HMAC secret key for signing.
 * @returns A HMAC-signed compact string (signature.base64payload).
 */
async function encodeState(
  data: Record<string, unknown>,
  secret: string,
): Promise<string> {
  try {
    const now = Date.now();
    const payload: OAuthState = {
      req: data,
      iat: now,
      exp: now + 10 * 60 * 1000, // 10 minute expiry
    };
    return await signState(payload, secret);
  } catch (error) {
    logError(error, {
      loggerScope: ["cloudflare", "approval-dialog"],
      extra: {
        message: "Error encoding approval dialog state",
      },
    });
    throw new Error("Could not encode state");
  }
}

/**
 * Decodes and verifies a HMAC-signed string back to its original data.
 * @param encoded - The HMAC-signed compact string.
 * @param secret - HMAC secret key for verification.
 * @returns The original data.
 * @throws Error if signature is invalid or state has expired.
 */
async function decodeState(
  encoded: string,
  secret: string,
): Promise<Record<string, unknown>> {
  try {
    const parsed = await verifyAndParseState(encoded, secret);
    return parsed.req;
  } catch (error) {
    logError(error, {
      loggerScope: ["cloudflare", "approval-dialog"],
      extra: {
        message:
          "Error decoding approval dialog state - signature verification failed or expired",
      },
    });
    throw new Error("Could not decode state - invalid signature or expired");
  }
}

/**
 * Renders an approval dialog for OAuth authorization
 * The dialog displays information about the client and server
 * and includes a form to submit approval
 *
 * @param request - The HTTP request
 * @param options - Configuration for the approval dialog
 * @returns A Response containing the HTML approval dialog
 */
export async function renderApprovalDialog(
  request: Request,
  options: ApprovalDialogOptions,
): Promise<Response> {
  const { client, scope, redirectUri, state, cookieSecret, defaultAccess } =
    options;
  const defaultAccessIds =
    defaultAccess === undefined
      ? new Set(APPROVABLE_ACCESS.map((access) => access.id))
      : new Set(filterApprovableAccessIds(defaultAccess));

  // Access definitions are bundled at build time. Tool counts are left out on
  // purpose: clients find tools through harness tool search, so the number of
  // tools an access adds says nothing useful about what the user is granting.
  // Each row is a <details>: the checkbox label toggles the grant, and the rest
  // of the row expands the description, so the list stays short without JS.
  const accessHtml = APPROVABLE_ACCESS.map(
    (access) => `
            <details class="access">
              <summary>
                <label>
                  <input type="checkbox" name="access" value="${sanitizeHtml(access.id)}"${defaultAccessIds.has(access.id) ? " checked" : ""}>
                  <span class="access-name">${sanitizeHtml(access.name)}</span>
                </label>
                <svg class="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </summary>
              <p class="access-description">${sanitizeHtml(access.description)}</p>
            </details>`,
  ).join("");

  // Encode state for form submission (HMAC-signed to prevent tampering)
  const encodedState = await encodeState(state, cookieSecret);

  // Sanitize any untrusted content
  const clientName = client?.clientName
    ? sanitizeHtml(client.clientName)
    : "Unknown MCP Client";
  // A monogram instead of the client's logoUri: the consent page should not
  // load images from a host the client picked.
  const clientInitial = sanitizeHtml(
    (client?.clientName?.trim()[0] ?? "?").toUpperCase(),
  );

  const clientUri = client?.clientUri
    ? sanitizeHtml(sanitizeHrefUrl(client.clientUri))
    : "";
  const policyUri = client?.policyUri
    ? sanitizeHtml(sanitizeHrefUrl(client.policyUri))
    : "";
  const tosUri = client?.tosUri
    ? sanitizeHtml(sanitizeHrefUrl(client.tosUri))
    : "";

  const rawRedirectUri =
    typeof redirectUri === "string" && redirectUri.length > 0
      ? redirectUri
      : client?.redirectUris.length === 1
        ? client.redirectUris[0]
        : null;

  const redirectWarningUri = rawRedirectUri
    ? sanitizeHtml(rawRedirectUri)
    : null;
  const redirectHost = rawRedirectUri ? getUrlHost(rawRedirectUri) : "";
  const redirectDestination = redirectHost
    ? `<strong>${sanitizeHtml(redirectHost)}</strong>`
    : "this URL";

  const redirectWarningsHtml = redirectWarningUri
    ? `
        <section class="redirect" aria-label="Redirect destination">
          <p>After approval, you will be redirected to ${redirectDestination}. Only approve if you recognize and trust this destination.</p>
          <code class="uri">${redirectWarningUri}</code>
        </section>`
    : "";

  const scopeHtml = scope
    ? `
        <section class="scope" role="note" aria-label="Session scope">
          <p class="scope-chip">Scoped to <strong>${sanitizeHtml(scope.organizationSlug)}</strong>${
            scope.projectSlug
              ? ` / <strong>${sanitizeHtml(scope.projectSlug)}</strong>`
              : ""
          }</p>
        </section>`
    : "";

  const linkAttrs = 'target="_blank" rel="noopener noreferrer"';
  const policyHtml =
    policyUri || tosUri
      ? `
        <p class="fine-print">By approving, you agree to ${clientName}'s ${[
          policyUri
            ? `<a href="${policyUri}" ${linkAttrs}>Privacy Policy</a>`
            : "",
          tosUri ? `<a href="${tosUri}" ${linkAttrs}>Terms of Service</a>` : "",
        ]
          .filter(Boolean)
          .join(" and ")}.</p>`
      : "";

  const sentryLogo = `<svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="M17.48 1.996c.45.26.823.633 1.082 1.083l13.043 22.622a2.962 2.962 0 0 1-2.562 4.44h-3.062c.043-.823.039-1.647 0-2.472h3.052a.488.488 0 0 0 .43-.734L16.418 4.315a.489.489 0 0 0-.845 0L12.582 9.51a23.16 23.16 0 0 1 7.703 8.362 23.19 23.19 0 0 1 2.8 11.024v1.234h-7.882v-1.236a15.284 15.284 0 0 0-6.571-12.543l-1.48 2.567a12.301 12.301 0 0 1 5.105 9.987v1.233h-9.3a2.954 2.954 0 0 1-2.56-1.48A2.963 2.963 0 0 1 .395 25.7l1.864-3.26a6.854 6.854 0 0 1 2.15 1.23l-1.883 3.266a.49.49 0 0 0 .43.734h6.758a9.985 9.985 0 0 0-4.83-7.272l-1.075-.618 3.927-6.835 1.075.615a17.728 17.728 0 0 1 6.164 5.956 17.752 17.752 0 0 1 2.653 8.154h2.959a20.714 20.714 0 0 0-3.05-9.627 20.686 20.686 0 0 0-7.236-7.036l-1.075-.618 4.215-7.309a2.958 2.958 0 0 1 4.038-1.083Z" fill="currentColor"></path></svg>`;

  // Layout follows the GitHub and Linear consent screens: one narrow card, the
  // two parties at the top, and a compact permission list. Colors and type
  // follow the mcp.sentry.dev web UI (src/client/index.css).
  const htmlContent = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${clientName} | Authorize Sentry MCP</title>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Rubik:wght@400;500;600&display=swap">
    <style>
      :root {
        color-scheme: dark;
        --bg: #160f24;
        --surface: #201633;
        --border: rgba(255, 255, 255, 0.1);
        --text: #ededed;
        --text-muted: #cbd5e1;
        --text-subtle: #94a3b8;
        --accent: #c4b5fd;
        --accent-hover: #ddd6fe;
        --warning: #fcd34d;
        --radius: 0.75rem;
      }

      * { box-sizing: border-box; }

      body {
        margin: 0;
        min-height: 100vh;
        padding: 3rem 1rem;
        background: var(--bg);
        color: var(--text);
        font-family: "Rubik", -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
        font-size: 0.9375rem;
        line-height: 1.5;
        -webkit-font-smoothing: antialiased;
      }

      p { margin: 0; }
      a { color: var(--accent); text-underline-offset: 2px; }
      a:hover { color: var(--accent-hover); }
      a:focus-visible, button:focus-visible, input:focus-visible, summary:focus-visible {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }

      main {
        max-width: 28rem;
        margin: 0 auto;
        padding: 2rem;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 1rem;
      }

      .parties {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 0.75rem;
        margin-bottom: 1.25rem;
      }

      .avatar {
        display: grid;
        place-items: center;
        width: 3rem;
        height: 3rem;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: #392f59;
        font-size: 1.25rem;
        font-weight: 600;
      }

      .avatar svg { width: 1.75rem; height: 1.75rem; }

      .connector {
        width: 2.5rem;
        border-top: 2px dotted var(--text-subtle);
      }

      h1 {
        margin: 0 0 1.5rem;
        font-size: 1.25rem;
        font-weight: 500;
        line-height: 1.35;
        text-align: center;
        text-wrap: balance;
      }

      h1 a { font-weight: 600; text-decoration: none; }
      h1 a:hover { text-decoration: underline; }

      .scope {
        margin: -0.75rem 0 1.5rem;
        text-align: center;
      }

      .scope-chip {
        display: inline-block;
        padding: 0.25rem 0.75rem;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: rgba(255, 255, 255, 0.05);
        color: var(--text-muted);
        font-size: 0.875rem;
      }

      .scope-chip strong { color: var(--text); font-weight: 500; }

      fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }

      .access-list {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        overflow: hidden;
      }

      .access + .access { border-top: 1px solid var(--border); }

      .access summary {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0 0.75rem 0 1rem;
        list-style: none;
        cursor: pointer;
      }

      .access summary::-webkit-details-marker { display: none; }
      .access summary:hover { background: rgba(255, 255, 255, 0.03); }

      .access label {
        display: flex;
        flex: 1;
        align-items: center;
        gap: 0.75rem;
        min-height: 3rem;
        cursor: pointer;
      }

      /* Drawn by hand: native dark-mode checkboxes render unchecked as a filled gray box. */
      .access input {
        flex-shrink: 0;
        display: grid;
        place-items: center;
        width: 1.125rem;
        height: 1.125rem;
        margin: 0;
        border: 1.5px solid var(--text-subtle);
        border-radius: 0.25rem;
        background: transparent;
        appearance: none;
        cursor: pointer;
      }

      .access input:checked {
        border-color: var(--accent);
        background: var(--accent);
      }

      .access input:checked::after {
        content: "";
        width: 0.3rem;
        height: 0.6rem;
        margin-top: -0.125rem;
        border: solid #000;
        border-width: 0 2px 2px 0;
        transform: rotate(45deg);
      }

      .access-name { font-weight: 500; }

      .chevron {
        flex-shrink: 0;
        width: 1rem;
        height: 1rem;
        color: var(--text-subtle);
        transition: transform 150ms;
      }

      .access[open] .chevron { transform: rotate(180deg); }

      .access-description {
        padding: 0 1rem 0.875rem 2.75rem;
        color: var(--text-muted);
        font-size: 0.875rem;
      }

      .actions {
        display: flex;
        flex-direction: row-reverse;
        gap: 0.75rem;
        margin-top: 1.5rem;
      }

      .button {
        flex: 1;
        min-height: 2.75rem;
        padding: 0.625rem 1rem;
        border: 1px solid transparent;
        border-radius: var(--radius);
        font: inherit;
        font-weight: 500;
        cursor: pointer;
        transition: background-color 150ms;
      }

      .button-primary { background: var(--accent); color: #000; }
      .button-primary:hover { background: var(--accent-hover); }

      .button-secondary {
        background: rgba(255, 255, 255, 0.05);
        border-color: rgba(255, 255, 255, 0.15);
        color: var(--text);
      }

      .button-secondary:hover { background: rgba(255, 255, 255, 0.1); }

      .redirect {
        margin-top: 1.25rem;
        color: var(--text-muted);
        font-size: 0.875rem;
        text-align: center;
        text-wrap: balance;
      }

      .redirect strong { color: var(--warning); font-weight: 500; }

      .uri {
        display: block;
        margin-top: 0.375rem;
        color: var(--text-muted);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 0.8125rem;
        word-break: break-all;
      }

      .fine-print {
        margin-top: 1.25rem;
        padding-top: 1.25rem;
        border-top: 1px solid var(--border);
        color: var(--text-subtle);
        font-size: 0.8125rem;
        text-align: center;
        text-wrap: balance;
      }

      @media (max-width: 480px) {
        body { padding: 1.5rem 0.75rem; }
        main { padding: 1.5rem 1.25rem; }
      }
    </style>
  </head>
  <body>
    <main>
      <div class="parties" aria-hidden="true">
        <span class="avatar">${clientInitial}</span>
        <span class="connector"></span>
        <span class="avatar">${sentryLogo}</span>
      </div>

      <h1>${clientUri ? `<a href="${clientUri}" ${linkAttrs}>${clientName}</a>` : `<strong>${clientName}</strong>`} wants to access your Sentry account</h1>
      ${scopeHtml}
      <form method="post" action="${new URL(request.url).pathname}" aria-label="Authorization form">
        <input type="hidden" name="state" value="${encodedState}">

        <fieldset aria-label="Permissions">
          <div class="access-list">${accessHtml}
          </div>
        </fieldset>

        <div class="actions">
          <button type="submit" name="decision" value="approve" class="button button-primary">Approve</button>
          <button type="submit" name="decision" value="deny" class="button button-secondary">Cancel</button>
        </div>
        ${redirectWarningsHtml}${policyHtml}
      </form>
    </main>
  </body>
</html>
`;

  return new Response(htmlContent, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
    },
  });
}

/**
 * The OAuth request fields the approval POST reads back from signed state.
 * Other fields from the original request pass through unchanged.
 */
const ApprovedAuthRequestSchema = z.looseObject({
  clientId: z.string().min(1),
  redirectUri: z.string(),
  state: z.string().optional(),
  resource: z.string().optional(),
});

const ApprovalStateSchema = z.looseObject({
  oauthReqInfo: ApprovedAuthRequestSchema,
  forcePrompt: z.boolean().optional(),
  idpHint: z.string().optional(),
});

/** The signed state the consent form passes back on submission. */
export type ApprovalState = z.infer<typeof ApprovalStateSchema>;

/**
 * Result of parsing an approval or denial from the consent form.
 */
export interface ParsedApprovalResult {
  /** The original state object passed through the form. */
  state: ApprovalState;
  /** Headers to set on approval. Empty when authorization is denied. */
  headers: Headers;
  /** Selected access. Empty when authorization is denied. */
  access: string[];
  /** Whether the user approved or denied authorization. */
  decision: "approve" | "deny";
}

/**
 * Parses the consent form and signs approval cookies only when approved.
 *
 * @param request - The incoming POST Request object containing the form data.
 * @param cookieSecret - The secret key used to sign the approval cookie.
 * @returns The parsed consent decision, state, access, and response headers.
 * @throws If the request method is not POST, form data is invalid, or state is missing.
 */
export async function parseRedirectApproval(
  request: Request,
  cookieSecret: string,
): Promise<ParsedApprovalResult> {
  if (request.method !== "POST") {
    throw new Error("Invalid request method. Expected POST.");
  }

  let state: ApprovalState;
  let clientId: string;
  let access: string[];
  let decision: "approve" | "deny";

  try {
    const formData = await request.formData();
    const encodedState = formData.get("state");
    const formDecision = formData.get("decision");

    if (typeof encodedState !== "string" || !encodedState) {
      throw new Error("Missing or invalid 'state' in form data.");
    }
    if (
      formDecision !== null &&
      formDecision !== "approve" &&
      formDecision !== "deny"
    ) {
      throw new Error("Invalid approval decision.");
    }

    // Decode and verify the state
    const decoded = ApprovalStateSchema.safeParse(
      await decodeState(encodedState, cookieSecret),
    );
    if (!decoded.success) {
      throw new Error("Could not extract clientId from state object.");
    }
    state = decoded.data;
    clientId = state.oauthReqInfo.clientId;

    // Extract access selections from checkboxes - collect all 'access' field values
    access = filterApprovableAccessIds(formData.getAll("access"));
    // Forms opened before this field existed submit no decision; those were
    // approval-only forms, so preserve their original behavior.
    decision = formDecision === "deny" ? "deny" : "approve";
  } catch (error) {
    logError(error, {
      loggerScope: ["cloudflare", "approval-dialog"],
      extra: {
        message: "Error processing approval form submission",
      },
    });
    throw new Error(
      `Failed to parse approval form: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (decision === "deny") {
    return { decision, state, headers: new Headers(), access: [] };
  }

  // Get existing approved clients
  const cookieHeader = request.headers.get("Cookie");
  const existingApprovedClients =
    (await getApprovedClientsFromCookie(cookieHeader, cookieSecret)) || [];

  // Add the newly approved client ID (avoid duplicates)
  const updatedApprovedClients = [
    ...new Set([...existingApprovedClients, clientId]),
  ];

  // Sign the updated approval list
  const payload = JSON.stringify(updatedApprovedClients);
  const newCookieValue = await createSignedCookieValue(payload, cookieSecret);

  const headers = new Headers();
  headers.append(
    "Set-Cookie",
    `${COOKIE_NAME}=${newCookieValue}; HttpOnly; Secure; Path=/; SameSite=Lax; Max-Age=${ONE_YEAR_IN_SECONDS}`,
  );
  headers.append(
    "Set-Cookie",
    await createAccessPreferencesSetCookie(
      request,
      clientId,
      access,
      cookieSecret,
    ),
  );

  return { decision, state, headers, access };
}

// sanitizeHtml function is now imported from "./html-utils"
