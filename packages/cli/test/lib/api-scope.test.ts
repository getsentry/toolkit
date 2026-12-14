/**
 * Tests for `extractRequiredScopes` — the 403-response scope parser
 * that powers the friendly "missing scope: event:read" hint in place
 * of the hardcoded "(org:read, project:read)" fallback.
 */

import { describe, expect, test } from "vitest";
import {
  extractRequiredScopes,
  leastPrivilegedScope,
  SENTRY_SCOPES,
} from "../../src/lib/api-scope.js";

describe("extractRequiredScopes", () => {
  test("returns [] for undefined or null detail", () => {
    expect(extractRequiredScopes(undefined)).toEqual([]);
    expect(extractRequiredScopes(null)).toEqual([]);
  });

  test("returns [] when the detail contains no recognizable scopes", () => {
    expect(
      extractRequiredScopes(
        "You do not have permission to perform this action.",
      ),
    ).toEqual([]);
  });

  test("ignores role scopes mentioned in member-project policy guidance", () => {
    expect(
      extractRequiredScopes(
        "Your organization has disabled this feature for members. " +
          "This is an org-level policy setting, not an auth issue. " +
          "You need org:admin/manager/owner role, or team:admin role on the team.",
      ),
    ).toEqual([]);
  });

  test("extracts a single scope from a detail string", () => {
    expect(
      extractRequiredScopes(
        "You do not have the required scope to perform this action. Required scopes: event:read",
      ),
    ).toEqual(["event:read"]);
  });

  test("extracts multiple scopes from a detail string preserving order", () => {
    expect(
      extractRequiredScopes(
        "Required scopes: event:read, project:write. Got: none.",
      ),
    ).toEqual(["event:read", "project:write"]);
  });

  test("deduplicates repeated scopes", () => {
    expect(
      extractRequiredScopes(
        "event:read is required. Try obtaining event:read scope.",
      ),
    ).toEqual(["event:read"]);
  });

  test("ignores random foo:bar substrings that aren't real scopes", () => {
    // The regex is anchored to the known resource namespace so that
    // response text mentioning things like `http:localhost` or
    // `timestamp:now` doesn't accidentally match.
    expect(
      extractRequiredScopes("http:localhost timestamp:now category:billing"),
    ).toEqual([]);
  });

  test("lowercases the matched scope identifier", () => {
    expect(extractRequiredScopes("Required: EVENT:READ")).toEqual([
      "event:read",
    ]);
  });

  test("pulls scopes from a structured `required` field", () => {
    expect(
      extractRequiredScopes({
        detail: "You do not have permission to perform this action.",
        required: ["event:read"],
      }),
    ).toEqual(["event:read"]);
  });

  test("pulls scopes from a structured `requiredScopes` field", () => {
    expect(
      extractRequiredScopes({
        detail: "Missing scopes.",
        requiredScopes: ["project:admin", "team:write"],
      }),
    ).toEqual(["project:admin", "team:write"]);
  });

  test("pulls scopes from a `scopes` field of {scope} objects", () => {
    expect(
      extractRequiredScopes({
        detail: "Missing scopes.",
        scopes: [{ scope: "org:read" }, { scope: "org:write" }],
      }),
    ).toEqual(["org:read", "org:write"]);
  });

  test("falls back to text scanning when the structured fields are absent", () => {
    // An object without the known field names gets serialized and
    // scanned — catches responses that carry scope info under a
    // non-standard key.
    expect(
      extractRequiredScopes({
        message: "Your token lacks project:read.",
      }),
    ).toEqual(["project:read"]);
  });

  test("ignores non-string entries in the required array", () => {
    expect(
      extractRequiredScopes({
        required: [42, null, "event:read", { unrelated: true }],
      }),
    ).toEqual(["event:read"]);
  });

  test("matches every scope in SENTRY_SCOPES", () => {
    expect(
      extractRequiredScopes(`Required scopes: ${SENTRY_SCOPES.join(", ")}`),
    ).toEqual(SENTRY_SCOPES);
  });

  test("SENTRY_SCOPES comes from @sentry/api without the OIDC scopes", () => {
    expect(SENTRY_SCOPES).toEqual(
      expect.arrayContaining(["dashboard:read", "org:tokens", "seer:read"]),
    );
    expect(
      SENTRY_SCOPES.filter((s) => ["openid", "profile", "email"].includes(s)),
    ).toEqual([]);
  });

  test("rejects scope-shaped strings that are not real Sentry scopes", () => {
    // Catches regressions where the regex accidentally widens to
    // `<ns>:<action>` products that Sentry doesn't actually define —
    // e.g. `release:read` (no `release` namespace; the real scope is
    // `project:releases`) or `alerts:admin` (no admin tier).
    expect(
      extractRequiredScopes(
        "Not real: release:read release:write alerts:admin team:superuser",
      ),
    ).toEqual([]);
  });
});

describe("leastPrivilegedScope", () => {
  test.each([
    [["event:admin", "event:read", "event:write"], "event:read"],
    [["org:admin", "org:write"], "org:write"],
    [
      ["project:admin", "project:releases", "project:write"],
      "project:releases",
    ],
    [["org:billing", "org:admin"], "org:admin"],
    [["org:billing"], undefined],
  ])("%j → %s", (scopes, expected) => {
    expect(leastPrivilegedScope(scopes)).toBe(expected);
  });
});
