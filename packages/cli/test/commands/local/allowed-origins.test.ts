/**
 * Tests for `--allowed-origin` parsing and matching.
 */

import { describe, expect, test } from "vitest";
import {
  createAllowedOrigins,
  isAllowedOrigin,
  parseAllowedOrigin,
  validateAllowedOriginsScope,
} from "../../../src/commands/local/allowed-origins.js";
import { ValidationError } from "../../../src/lib/errors.js";

describe("parseAllowedOrigin", () => {
  test("normalizes full origins the way browsers send them", () => {
    expect(parseAllowedOrigin("https://MyApp.local:3000/")).toBe(
      "https://myapp.local:3000",
    );
    expect(parseAllowedOrigin(" https://ngrok.io:443 ")).toBe(
      "https://ngrok.io",
    );
  });

  test("keeps bare hostnames as hostnames", () => {
    expect(parseAllowedOrigin("MyApp.Local")).toBe("myapp.local");
  });

  test.each([
    "",
    "*",
    "*.myapp.local",
    "https://*.myapp.local",
    "ftp://myapp.local",
    "https://myapp.local/app",
    "https://myapp.local?x=1",
    "https://user@myapp.local",
    "myapp.local:3000",
    "myapp.local/app",
  ])("rejects %j", (value) => {
    expect(() => parseAllowedOrigin(value)).toThrow(ValidationError);
  });
});

describe("isAllowedOrigin", () => {
  const allowed = createAllowedOrigins([
    parseAllowedOrigin("https://myapp.local:3000"),
    parseAllowedOrigin("dev.test"),
  ]);

  test("matches a full origin exactly", () => {
    expect(isAllowedOrigin(allowed, "https://myapp.local:3000")).toBe(true);
    expect(isAllowedOrigin(allowed, "http://myapp.local:3000")).toBe(false);
    expect(isAllowedOrigin(allowed, "https://myapp.local")).toBe(false);
  });

  test("matches a bare hostname on any scheme and port, without subdomains", () => {
    expect(isAllowedOrigin(allowed, "http://dev.test")).toBe(true);
    expect(isAllowedOrigin(allowed, "https://dev.test:8443")).toBe(true);
    expect(isAllowedOrigin(allowed, "https://api.dev.test")).toBe(false);
    expect(isAllowedOrigin(allowed, "https://dev.test.example.com")).toBe(
      false,
    );
  });

  test("rejects values that are not a serialized origin", () => {
    expect(isAllowedOrigin(allowed, undefined)).toBe(false);
    expect(isAllowedOrigin(allowed, "null")).toBe(false);
    expect(isAllowedOrigin(allowed, "https://dev.test/")).toBe(false);
    expect(isAllowedOrigin(createAllowedOrigins([]), "http://dev.test")).toBe(
      false,
    );
  });
});

describe("validateAllowedOriginsScope", () => {
  test("refuses --allowed-origin with --session", () => {
    expect(() => validateAllowedOriginsScope(["myapp.local"], "web")).toThrow(
      /--session/,
    );
    expect(() => validateAllowedOriginsScope(["myapp.local"], "")).toThrow(
      /--session/,
    );
    expect(() =>
      validateAllowedOriginsScope(["myapp.local"], undefined),
    ).not.toThrow();
    expect(() => validateAllowedOriginsScope(undefined, "web")).not.toThrow();
  });
});
