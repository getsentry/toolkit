/**
 * Tests for `resolveOAuthScopeString` — the helper that maps `auth login`
 * scope-selection flags (--read-only / --scope) to the space-joined scope
 * string sent in the OAuth device-code request.
 *
 * Core invariants (default = full set, read-only subset, explicit-scope
 * round-trips) are covered with property-based tests; the remaining cases
 * document specific error behavior and edge cases.
 */

import {
  constantFrom,
  assert as fcAssert,
  property,
  uniqueArray,
} from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";
import { SENTRY_SCOPES } from "../../src/lib/api-scope.js";
import { ValidationError } from "../../src/lib/errors.js";
import {
  OAUTH_SCOPES,
  exchangeSetupCode,
  performDeviceFlow,
  resolveOAuthScopeString,
} from "../../src/lib/oauth.js";
import { DEFAULT_NUM_RUNS } from "../model-based/helpers.js";
import { at } from "../helpers.js";

const knownScopeArb = constantFrom(...SENTRY_SCOPES);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("performDeviceFlow polling", () => {
  test("keeps the interval for pending responses and adds five seconds after slow_down", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);

    const token = {
      access_token: "test-token",
      token_type: "Bearer",
      expires_in: 3600,
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          device_code: "test-code",
          user_code: "ABCD",
          verification_uri: "https://sentry.example/oauth/device/",
          interval: 1,
          expires_in: 30,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: "authorization_pending" }, { status: 400 }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: "slow_down" }, { status: 400 }),
      )
      .mockResolvedValueOnce(Response.json(token));
    vi.stubGlobal("fetch", fetchMock);

    const result = performDeviceFlow({ onUserCode: vi.fn() });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(5999);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual(token);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  test.each([
    [
      "access_denied",
      "You denied the authorization request. Y tho? Run 'sentry auth login' if you change your mind.",
    ],
    [
      "expired_token",
      "Device code expired. Please run 'sentry auth login' again.",
    ],
    ["invalid_grant", "Token was rejected"],
  ])("reports %s with the CLI's error message", async (code, message) => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          device_code: "test-code",
          user_code: "ABCD",
          verification_uri: "https://sentry.example/oauth/device/",
          interval: 1,
          expires_in: 30,
        }),
      )
      .mockResolvedValueOnce(
        Response.json(
          { error: code, error_description: "Token was rejected" },
          { status: 400 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = performDeviceFlow({ onUserCode: vi.fn() });
    const rejection = expect(result).rejects.toMatchObject({
      name: "DeviceFlowError",
      code: "authorization_failed",
      message,
    });
    await vi.advanceTimersByTimeAsync(1000);
    await rejection;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("device code request scopes", () => {
  const deviceCode = {
    device_code: "test-code",
    user_code: "ABCD",
    verification_uri: "https://sentry.example/oauth/device/",
    interval: 1,
    expires_in: 30,
  };

  function unknownScope(scope: string): Response {
    return Response.json(
      { error: "invalid_scope", error_description: `Unknown scope: ${scope}` },
      { status: 400 },
    );
  }

  function requestedScopes(fetchMock: ReturnType<typeof vi.fn>): string[][] {
    return fetchMock.mock.calls.map(([, init]) =>
      (new URLSearchParams(String(init.body)).get("scope") ?? "").split(" "),
    );
  }

  test("drops the opt-in scopes a server doesn't know from the default login", async () => {
    // Fake timers keep the poll that follows from reaching the network.
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(unknownScope("org:tokens"))
      .mockResolvedValueOnce(unknownScope("org:ci"))
      .mockResolvedValueOnce(unknownScope("inbox:read"))
      .mockResolvedValueOnce(unknownScope("inbox:write"))
      .mockResolvedValueOnce(Response.json(deviceCode))
      .mockReturnValue(new Promise(() => undefined));
    vi.stubGlobal("fetch", fetchMock);
    const onUserCode = vi.fn();

    void performDeviceFlow({ onUserCode }, 30_000);
    await vi.waitFor(() => expect(onUserCode).toHaveBeenCalledOnce());
    const [first, second, third, fourth, fifth] = requestedScopes(fetchMock);
    expect(first).toEqual([
      ...OAUTH_SCOPES,
      "org:tokens",
      "org:ci",
      "inbox:read",
      "inbox:write",
    ]);
    expect(second).toEqual([
      ...OAUTH_SCOPES,
      "org:ci",
      "inbox:read",
      "inbox:write",
    ]);
    expect(third).toEqual([...OAUTH_SCOPES, "inbox:read", "inbox:write"]);
    expect(fourth).toEqual([...OAUTH_SCOPES, "inbox:write"]);
    expect(fifth).toEqual([...OAUTH_SCOPES]);
  });

  test.each([
    ["an elevation that needs it", [...OAUTH_SCOPES, "org:tokens"].join(" ")],
    // `token create` and the wizard need exactly the default set.
    [
      "an elevation that needs every default scope",
      [...OAUTH_SCOPES, "org:tokens", "org:ci"].join(" "),
    ],
    ["an explicit scope list", "org:read org:tokens"],
  ])("keeps an unknown token scope in %s", async (_case, scope) => {
    const fetchMock = vi.fn().mockResolvedValue(unknownScope("org:tokens"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      performDeviceFlow({ onUserCode: vi.fn() }, 30_000, scope),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  test("does not drop default scopes a server rejects", async () => {
    const fetchMock = vi.fn().mockResolvedValue(unknownScope("alerts:write"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      performDeviceFlow({ onUserCode: vi.fn() }, 30_000),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("resolveOAuthScopeString", () => {
  test("default scopes include Team Admin for project creation", () => {
    expect(OAUTH_SCOPES).toContain("team:admin");
  });

  test("default scopes include org:integrations but not org:admin", () => {
    expect(OAUTH_SCOPES).toContain("org:integrations");
    expect(OAUTH_SCOPES).not.toContain("org:admin");
  });

  test("default (no selection) asks for OAUTH_SCOPES and the opt-in scopes", () => {
    const defaults = [
      ...OAUTH_SCOPES,
      "org:tokens",
      "org:ci",
      "inbox:read",
      "inbox:write",
    ].join(" ");
    expect(resolveOAuthScopeString()).toBe(defaults);
    expect(resolveOAuthScopeString({})).toBe(defaults);
  });

  test("readOnly returns only :read scopes from OAUTH_SCOPES", () => {
    const result = resolveOAuthScopeString({ readOnly: true }).split(" ");
    expect(result.length).toBeGreaterThan(0);
    for (const scope of result) {
      expect(scope.endsWith(":read")).toBe(true);
    }
    // Every read scope the CLI requests is present.
    const expected = OAUTH_SCOPES.filter((s) => s.endsWith(":read"));
    expect(result).toEqual(expected);
  });

  test("readOnly never includes write or admin scopes", () => {
    const result = resolveOAuthScopeString({ readOnly: true });
    expect(result).not.toContain(":write");
    expect(result).not.toContain(":admin");
  });

  test("readOnly is ignored when explicit scopes are provided", () => {
    // `scopes` takes precedence over `readOnly`.
    expect(
      resolveOAuthScopeString({ readOnly: true, scopes: ["project:write"] }),
    ).toBe("project:write");
  });

  test("explicit scopes preserve first-seen order and lowercase", () => {
    expect(
      resolveOAuthScopeString({ scopes: ["ORG:READ", "project:read"] }),
    ).toBe("org:read project:read");
  });

  test("explicit scopes are de-duplicated", () => {
    expect(
      resolveOAuthScopeString({
        scopes: ["org:read", "project:read", "org:read"],
      }),
    ).toBe("org:read project:read");
  });

  test("blank entries are skipped", () => {
    expect(resolveOAuthScopeString({ scopes: ["  ", "org:read", ""] })).toBe(
      "org:read",
    );
  });

  test("throws ValidationError with field 'scope' for unknown scope", () => {
    try {
      resolveOAuthScopeString({ scopes: ["not:a:scope"] });
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).field).toBe("scope");
      expect((error as ValidationError).message).toContain("not:a:scope");
    }
  });

  test("throws ValidationError when scopes resolve to empty", () => {
    expect(() => resolveOAuthScopeString({ scopes: [] })).toThrow(
      ValidationError,
    );
    expect(() => resolveOAuthScopeString({ scopes: ["", "   "] })).toThrow(
      ValidationError,
    );
  });
});

describe("property: resolveOAuthScopeString", () => {
  test("any subset of SENTRY_SCOPES round-trips to its space-joined form", () => {
    fcAssert(
      property(uniqueArray(knownScopeArb, { minLength: 1 }), (scopes) => {
        const result = resolveOAuthScopeString({ scopes });
        // Order preserved, lowercase, space-joined.
        expect(result).toBe(scopes.map((s) => s.toLowerCase()).join(" "));
      }),
      { numRuns: DEFAULT_NUM_RUNS },
    );
  });

  test("any single known scope is accepted", () => {
    fcAssert(
      property(knownScopeArb, (scope) => {
        expect(resolveOAuthScopeString({ scopes: [scope] })).toBe(scope);
      }),
      { numRuns: DEFAULT_NUM_RUNS },
    );
  });
});

describe("setup-code exchange", () => {
  test("posts the setup grant once and refuses redirects", async () => {
    const token = {
      access_token: "access-token",
      token_type: "bearer",
      expires_in: 3600,
      refresh_token: "refresh-token",
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(Response.json(token));
    vi.stubGlobal("fetch", fetch);
    expect(
      await exchangeSetupCode("private-code", "https://sentry.example.com"),
    ).toEqual(token);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = at(fetch.mock.calls, 0);
    expect(url).toBe("https://sentry.example.com/oauth/token/");
    expect(init?.redirect).toBe("error");
    const body = init?.body;
    if (!(body instanceof URLSearchParams)) {
      throw new Error("Expected a form-encoded token request body");
    }
    expect(body.get("grant_type")).toBe(
      "urn:sentry:params:oauth:grant-type:setup_code",
    );
    expect(body.get("setup_code")).toBe("private-code");
    expect(body.get("client_id")).toBeTruthy();
  });

  test.each([
    Response.json({ error: "private-code" }, { status: 400 }),
    Response.json({ access_token: 123 }),
    new Response("private-code"),
  ])(
    "rejects errors and malformed responses without echoing secrets",
    async (response) => {
      const fetch = vi.fn().mockResolvedValue(response);
      vi.stubGlobal("fetch", fetch);
      await exchangeSetupCode(
        "private-code",
        "https://sentry.example.com",
      ).then(
        () => expect.unreachable("A rejected exchange must fail"),
        (error: unknown) => {
          expect(String(error)).toContain("Generate a new setup code");
          expect(String(error)).not.toContain("private-code");
        },
      );
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
});
