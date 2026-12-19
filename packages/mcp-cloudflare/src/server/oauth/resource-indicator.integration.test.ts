import { createExecutionContext, env } from "cloudflare:test";
import { getOAuthApi } from "@cloudflare/workers-oauth-provider";
import { describe, expect, it } from "vitest";
import { SCOPES } from "../../constants";
import { createPkcePair } from "../../test-utils/pkce";
import app from "../app";
import handler from "../index";
import mcpHandler from "../lib/mcp-handler";
import type { Env, WorkerProps } from "../types";
import { CLIENT_ID_METADATA_DOCUMENTS } from "./client-metadata";
import { withProviderResource } from "./resource";
import { parseResourceMcpConstraints } from "./resource-scope";

// Every grant is bound to the one provider resource, `/mcp`. Clients
// disagree about whether the RFC 8707 `resource` carries the query string of
// the configured MCP URL (`?utm_source=plugin`, `?codemode=false`) or a
// trailing slash, so a login with one form followed by a token request with
// the other must not fail with `invalid_target`. The org/project scope of the
// URL the user authorized is kept in the grant props and enforced on every
// MCP request.

const ORIGIN = "https://mcp.sentry.dev";
const REDIRECT_URI = "http://127.0.0.1:43127/callback";
const workerEnv = {
  ...(env as Record<string, unknown>),
  CF_VERSION_METADATA: { id: "test-version-id" },
} as Env;

function createOAuthApi() {
  return getOAuthApi(
    {
      apiRoute: "/mcp",
      apiHandler: mcpHandler,
      defaultHandler: app,
      authorizeEndpoint: "/oauth/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      resourceMetadata: {
        resource: "https://mcp.sentry.dev/mcp",
        authorization_servers: ["https://mcp.sentry.dev"],
      },
      clientIdMetadataDocumentEnabled: true,
      clientIdMetadataDocuments: CLIENT_ID_METADATA_DOCUMENTS,
      scopesSupported: Object.keys(SCOPES),
    },
    workerEnv,
  );
}

async function authorize(resource: string) {
  const oauthApi = createOAuthApi();
  const client = await oauthApi.createClient({
    clientName: "resource indicator test client",
    redirectUris: [REDIRECT_URI],
    tokenEndpointAuthMethod: "none",
  });
  const { codeVerifier, codeChallenge } = await createPkcePair();
  const url = new URL("/oauth/authorize", ORIGIN);
  for (const [name, value] of Object.entries({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: REDIRECT_URI,
    scope: "org:read",
    state: "test-state",
    resource,
    code_challenge: codeChallenge,
    code_challenge_method: "S256",
  })) {
    url.searchParams.set(name, value);
  }
  // As the authorize route and callback do: the grant is bound to the
  // provider's one resource and the URL's org/project scope goes in props.
  const request = await oauthApi.parseAuthRequest(
    await withProviderResource(new Request(url)),
  );
  const scope = parseResourceMcpConstraints(resource);
  const { redirectTo } = await oauthApi.completeAuthorization({
    request,
    userId: "test-user-123",
    metadata: {},
    scope: ["org:read"],
    props: {
      id: "test-user-123",
      clientId: client.clientId,
      accessToken: "upstream-access-token",
      refreshToken: "upstream-refresh-token",
      accessTokenExpiresAt: Date.now() + 60 * 60 * 1000,
      scope: "org:read",
      grantedSkills: ["inspect"],
      constraintOrganizationSlug: scope?.organizationSlug ?? null,
      constraintProjectSlug: scope?.projectSlug ?? null,
    } satisfies WorkerProps,
    revokeExistingGrants: false,
  });
  const code = new URL(redirectTo).searchParams.get("code");
  if (!code) throw new Error("Authorization did not issue a code");
  return { clientId: client.clientId, code, codeVerifier };
}

function requestToken(parameters: Record<string, string>) {
  return handler.fetch(
    new Request(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(parameters).toString(),
    }),
    workerEnv,
    createExecutionContext(),
  );
}

async function exchangeCode(
  authorization: Awaited<ReturnType<typeof authorize>>,
  resource: string,
) {
  return await requestToken({
    grant_type: "authorization_code",
    client_id: authorization.clientId,
    redirect_uri: REDIRECT_URI,
    code: authorization.code,
    code_verifier: authorization.codeVerifier,
    resource,
  });
}

function callMcp(path: string, accessToken: string) {
  return handler.fetch(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "resource-indicator-test", version: "1.0.0" },
        },
      }),
    }),
    workerEnv,
    createExecutionContext(),
  );
}

async function expectAccepted(path: string, accessToken: string) {
  const response = await callMcp(path, accessToken);
  expect(response.status).toBe(200);
  await response.body?.cancel();
}

describe("RFC 8707 resource indicators", () => {
  it("exchanges a code when the login carried the query and the token request does not", async () => {
    const authorization = await authorize(`${ORIGIN}/mcp?utm_source=plugin`);
    const response = await exchangeCode(authorization, `${ORIGIN}/mcp`);
    expect(response.status).toBe(200);
    const tokens = await response.json<{ access_token: string }>();
    await expectAccepted("/mcp?utm_source=plugin", tokens.access_token);
    await expectAccepted("/mcp", tokens.access_token);
  });

  it("refreshes when the refresh request adds a query the login did not have", async () => {
    const authorization = await authorize(`${ORIGIN}/mcp`);
    const exchange = await exchangeCode(authorization, `${ORIGIN}/mcp`);
    expect(exchange.status).toBe(200);
    const { refresh_token } = await exchange.json<{ refresh_token: string }>();

    const refresh = await requestToken({
      grant_type: "refresh_token",
      client_id: authorization.clientId,
      refresh_token,
      resource: `${ORIGIN}/mcp?codemode=false`,
    });
    expect(refresh.status).toBe(200);
    const tokens = await refresh.json<{ access_token: string }>();
    await expectAccepted("/mcp", tokens.access_token);
    await expectAccepted("/mcp?codemode=false", tokens.access_token);
  });

  it("refreshes a scoped grant for its own URL and narrower ones", async () => {
    const authorization = await authorize(`${ORIGIN}/mcp/sentry`);
    const exchange = await exchangeCode(authorization, `${ORIGIN}/mcp/sentry`);
    const { refresh_token } = await exchange.json<{ refresh_token: string }>();

    const ownUrl = await requestToken({
      grant_type: "refresh_token",
      client_id: authorization.clientId,
      refresh_token,
      resource: `${ORIGIN}/mcp/sentry?utm_source=plugin`,
    });
    expect(ownUrl.status).toBe(200);
    const rotated = await ownUrl.json<{ refresh_token: string }>();

    const narrower = await requestToken({
      grant_type: "refresh_token",
      client_id: authorization.clientId,
      refresh_token: rotated.refresh_token,
      resource: `${ORIGIN}/mcp/sentry/backend`,
    });
    expect(narrower.status).toBe(200);
    await narrower.body?.cancel();
  });

  // MCP clients refresh after a 401 and only authorize again when the refresh
  // fails, so a refresh for a URL outside the grant's scope must fail.
  it.each([`${ORIGIN}/mcp`, `${ORIGIN}/mcp/other`])(
    "refuses to refresh an organization-scoped grant for %s",
    async (resource) => {
      const authorization = await authorize(`${ORIGIN}/mcp/sentry`);
      const exchange = await exchangeCode(
        authorization,
        `${ORIGIN}/mcp/sentry`,
      );
      const { refresh_token } = await exchange.json<{
        refresh_token: string;
      }>();

      const refresh = await requestToken({
        grant_type: "refresh_token",
        client_id: authorization.clientId,
        refresh_token,
        resource,
      });
      expect(refresh.status).toBe(400);
      expect(await refresh.json()).toMatchObject({ error: "invalid_grant" });
    },
  );

  it("exchanges a code when only a trailing slash differs", async () => {
    const authorization = await authorize(`${ORIGIN}/mcp/`);
    const response = await exchangeCode(authorization, `${ORIGIN}/mcp`);
    expect(response.status).toBe(200);
    const tokens = await response.json<{ access_token: string }>();
    await expectAccepted("/mcp", tokens.access_token);
  });

  it("exchanges a code when both requests carry the query", async () => {
    const authorization = await authorize(`${ORIGIN}/mcp?utm_source=plugin`);
    const response = await exchangeCode(
      authorization,
      `${ORIGIN}/mcp?utm_source=plugin`,
    );
    expect(response.status).toBe(200);
    const tokens = await response.json<{ access_token: string }>();
    await expectAccepted("/mcp", tokens.access_token);
  });

  it("keeps the authorized scope when the token request names another MCP path", async () => {
    const authorization = await authorize(`${ORIGIN}/mcp/sentry`);
    const response = await exchangeCode(authorization, `${ORIGIN}/mcp/other`);
    expect(response.status).toBe(200);
    const tokens = await response.json<{ access_token: string }>();
    const other = await callMcp("/mcp/other", tokens.access_token);
    expect(other.status).toBe(401);
    await other.body?.cancel();
  });

  it("rejects a token request for a resource on another origin", async () => {
    const authorization = await authorize(`${ORIGIN}/mcp`);
    const response = await exchangeCode(
      authorization,
      "https://attacker.example/mcp",
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_target" });
  });

  it("rejects a token scoped to one organization on a broader or different URL", async () => {
    const authorization = await authorize(
      `${ORIGIN}/mcp/sentry?utm_source=plugin`,
    );
    const response = await exchangeCode(authorization, `${ORIGIN}/mcp/sentry`);
    expect(response.status).toBe(200);
    const tokens = await response.json<{ access_token: string }>();
    const rejected = await Promise.all(
      ["/mcp/other", "/mcp"].map((path) => callMcp(path, tokens.access_token)),
    );
    for (const response of rejected) {
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toMatch(
        /^Bearer error="invalid_token"/,
      );
    }
    await Promise.all(rejected.map((response) => response.text()));
  });
});

// workers-oauth-provider 0.x stored the `resource` a client sent, as sent,
// such as `/mcp?utm_source=plugin` or `/mcp/<org>`. 1.x compares the stored
// value exactly with `/mcp`, so the worker moves those records onto `/mcp`
// and replays the request (see `rebindLegacyResource`).
describe("grants and tokens stored by 0.x", () => {
  async function sha256Hex(value: string) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(value),
    );
    return Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  }

  async function issueTokens(resource: string) {
    const authorization = await authorize(resource);
    const exchange = await exchangeCode(authorization, resource);
    expect(exchange.status).toBe(200);
    const tokens = await exchange.json<{
      access_token: string;
      refresh_token: string;
    }>();
    const [userId, grantId] = tokens.access_token.split(":");
    return {
      ...tokens,
      clientId: authorization.clientId,
      grantKey: `grant:${userId}:${grantId}`,
      tokenKey: `token:${userId}:${grantId}:${await sha256Hex(tokens.access_token)}`,
    };
  }

  // Rewrites the stored records the way 0.x left them.
  async function storeAs0x(
    issued: Awaited<ReturnType<typeof issueTokens>>,
    resource: string,
  ) {
    const kv = workerEnv.OAUTH_KV;
    const { value: grant, metadata } = await kv.getWithMetadata<
      Record<string, unknown>
    >(issued.grantKey, { type: "json" });
    const token = await kv.get<Record<string, unknown>>(issued.tokenKey, {
      type: "json",
    });
    if (!grant || !token) throw new Error("Issued records are missing");
    await kv.put(
      issued.grantKey,
      JSON.stringify({ ...grant, resource }),
      metadata ? { metadata } : {},
    );
    await kv.put(
      issued.tokenKey,
      JSON.stringify({ ...token, audience: resource }),
    );
    return metadata;
  }

  it("refreshes a grant stored for the URL with its query", async () => {
    const issued = await issueTokens(`${ORIGIN}/mcp`);
    const metadata = await storeAs0x(issued, `${ORIGIN}/mcp?utm_source=plugin`);

    const refresh = await requestToken({
      grant_type: "refresh_token",
      client_id: issued.clientId,
      refresh_token: issued.refresh_token,
      resource: `${ORIGIN}/mcp?utm_source=plugin`,
    });
    expect(refresh.status).toBe(200);
    const tokens = await refresh.json<{ access_token: string }>();
    await expectAccepted("/mcp?utm_source=plugin", tokens.access_token);

    const stored = await workerEnv.OAUTH_KV.getWithMetadata<{
      resource: unknown;
    }>(issued.grantKey, { type: "json" });
    expect(stored.value?.resource).toBe(`${ORIGIN}/mcp`);
    expect(stored.metadata).toEqual(metadata);
  });

  it("accepts an access token stored for the URL with its query", async () => {
    const issued = await issueTokens(`${ORIGIN}/mcp`);
    await storeAs0x(issued, `${ORIGIN}/mcp?codemode=false`);

    await expectAccepted("/mcp?codemode=false", issued.access_token);
    const token = await workerEnv.OAUTH_KV.get<{ audience: unknown }>(
      issued.tokenKey,
      { type: "json" },
    );
    expect(token?.audience).toBe(`${ORIGIN}/mcp`);
  });

  it("keeps the organization scope of a grant stored for an organization URL", async () => {
    const issued = await issueTokens(`${ORIGIN}/mcp/sentry`);
    await storeAs0x(issued, `${ORIGIN}/mcp/sentry`);

    // The token is moved onto `/mcp`, and the handler still refuses it
    // outside its organization.
    const broader = await callMcp("/mcp", issued.access_token);
    expect(broader.status).toBe(401);
    expect(broader.headers.get("WWW-Authenticate")).toContain(
      "scoped to an organization",
    );
    await broader.text();
    const token = await workerEnv.OAUTH_KV.get<{ audience: unknown }>(
      issued.tokenKey,
      { type: "json" },
    );
    expect(token?.audience).toBe(`${ORIGIN}/mcp`);

    const refresh = await requestToken({
      grant_type: "refresh_token",
      client_id: issued.clientId,
      refresh_token: issued.refresh_token,
      resource: `${ORIGIN}/mcp/sentry`,
    });
    expect(refresh.status).toBe(200);
    await refresh.body?.cancel();
  });

  it("leaves a grant stored for another server refused", async () => {
    const issued = await issueTokens(`${ORIGIN}/mcp`);
    await storeAs0x(issued, "https://other.example/mcp");

    const refresh = await requestToken({
      grant_type: "refresh_token",
      client_id: issued.clientId,
      refresh_token: issued.refresh_token,
    });
    expect(refresh.status).toBe(400);
    expect(await refresh.json()).toMatchObject({ error: "invalid_grant" });
    const rejected = await callMcp("/mcp", issued.access_token);
    expect(rejected.status).toBe(401);
    await rejected.text();
  });

  it("does not move a grant for a refresh token it did not issue", async () => {
    const issued = await issueTokens(`${ORIGIN}/mcp`);
    await storeAs0x(issued, `${ORIGIN}/mcp?utm_source=plugin`);
    const [userId, grantId] = issued.refresh_token.split(":");

    const refresh = await requestToken({
      grant_type: "refresh_token",
      client_id: issued.clientId,
      refresh_token: `${userId}:${grantId}:not-the-secret`,
    });
    expect(refresh.status).toBe(400);
    await refresh.body?.cancel();
    const stored = await workerEnv.OAUTH_KV.get<{ resource: unknown }>(
      issued.grantKey,
      { type: "json" },
    );
    expect(stored?.resource).toBe(`${ORIGIN}/mcp?utm_source=plugin`);
  });
});
