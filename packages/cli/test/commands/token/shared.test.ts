/**
 * Token command shared helper tests
 */

import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("../../../src/lib/scope-recovery.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/scope-recovery.js")>();
  return { ...actual, ensureScopesForAction: vi.fn() };
});

import {
  CREATE_SCOPES,
  ensureTokenScopes,
  explainTokenForbidden,
} from "../../../src/commands/token/shared.js";
import { ApiError, AuthError } from "../../../src/lib/errors.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for vi.mocked access
import * as scopeRecovery from "../../../src/lib/scope-recovery.js";

describe("ensureTokenScopes", () => {
  const ensureScopesSpy = vi.mocked(scopeRecovery.ensureScopesForAction);

  afterEach(() => ensureScopesSpy.mockReset());

  test("reports whether the scopes are still missing", async () => {
    ensureScopesSpy.mockResolvedValue("ready");
    await expect(ensureTokenScopes(CREATE_SCOPES, "x")).resolves.toBe(false);

    ensureScopesSpy.mockResolvedValue("elevated");
    await expect(ensureTokenScopes(CREATE_SCOPES, "x")).resolves.toBe(false);

    ensureScopesSpy.mockResolvedValue("unavailable");
    await expect(ensureTokenScopes(CREATE_SCOPES, "x")).resolves.toBe(true);
  });

  test("throws when the authorization is not completed", async () => {
    ensureScopesSpy.mockResolvedValue("declined");
    await expect(ensureTokenScopes(CREATE_SCOPES, "x")).rejects.toThrow(
      AuthError,
    );
  });
});

describe("explainTokenForbidden", () => {
  test("passes through errors other than 403", () => {
    const error = new ApiError("Not found", 404);
    expect(explainTokenForbidden(error, CREATE_SCOPES, false)).toBe(error);
  });

  test("names the auth method, scopes, and role on a 403", () => {
    const error = explainTokenForbidden(
      new ApiError("Forbidden", 403),
      CREATE_SCOPES,
      false,
    );
    expect(error).toBeInstanceOf(ApiError);
    const detail = (error as ApiError).detail;
    expect(detail).toContain("sentry auth login");
    expect(detail).toContain("org:tokens, org:read, org:ci");
    expect(detail).toContain("org role");
  });

  test("says how to re-authorize when elevation was skipped", () => {
    const error = explainTokenForbidden(
      new ApiError("Forbidden", 403),
      CREATE_SCOPES,
      true,
    );
    expect((error as ApiError).detail).toContain(
      "skipped with --yes, --json, or --dry-run",
    );
  });
});
