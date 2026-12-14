import { createExecutionContext, env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PKCE_CODE_CHALLENGE } from "../../test-utils/pkce";
import handler from "../index";
import type { Env } from "../types";

const { logWarn } = vi.hoisted(() => ({ logWarn: vi.fn() }));

vi.mock("@sentry/mcp-core/telem/logging", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sentry/mcp-core/telem/logging")>()),
  logWarn,
}));

const ORIGIN = "https://mcp.sentry.dev";
const CLIENT_ID = "https://client.example.com/oauth/client.json";
const REDIRECT_URI = "http://127.0.0.1/callback";
const workerEnv = {
  ...(env as Record<string, unknown>),
  CF_VERSION_METADATA: { id: "test-version-id" },
} as Env;

function authorize() {
  const url = new URL("/oauth/authorize", ORIGIN);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: "org:read",
    state: "test-state",
    resource: `${ORIGIN}/mcp`,
    code_challenge: PKCE_CODE_CHALLENGE,
    code_challenge_method: "S256",
  }).toString();
  return handler.fetch(new Request(url), workerEnv, createExecutionContext());
}

describe("authorization with a nonconforming client metadata document", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    logWarn.mockReset();
  });

  it("accepts a redirected metadata fetch and logs it", async () => {
    // The authorize route resolves the client more than once.
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      const metadata = Response.json({
        client_id: CLIENT_ID,
        client_name: "Redirected client",
        redirect_uris: [REDIRECT_URI],
      });
      Object.defineProperty(metadata, "redirected", { value: true });
      Object.defineProperty(metadata, "url", {
        value: "https://cdn.example.net/client.json",
      });
      return metadata;
    });

    const response = await authorize();

    expect(response.status).toBe(200);
    expect(logWarn).toHaveBeenCalledWith(
      "OAuth client metadata does not conform to CIMD",
      expect.objectContaining({
        extra: {
          clientIdHost: "client.example.com",
          "app.client.cimd.nonconformance": "redirect_followed",
          "app.client.cimd.requirement": "must",
        },
      }),
    );
  });

  it("does not log a metadata document that the provider rejects", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      const metadata = Response.json({
        client_id: CLIENT_ID,
        redirect_uris: [REDIRECT_URI],
      });
      Object.defineProperty(metadata, "redirected", { value: true });
      return metadata;
    });

    const response = await authorize();

    expect(response.status).toBe(400);
    expect(logWarn).not.toHaveBeenCalledWith(
      "OAuth client metadata does not conform to CIMD",
      expect.anything(),
    );
  });
});
