import { describe, expect, it } from "vitest";
import {
  canonicalMcpResource,
  toProviderResource,
  withProviderResource,
} from "./resource";

const ORIGIN = "https://mcp.sentry.dev";
const REQUEST_URL = new URL(`${ORIGIN}/oauth/token`);

describe("canonicalMcpResource", () => {
  it.each([
    ["/mcp", `${ORIGIN}/mcp`],
    ["/mcp/", `${ORIGIN}/mcp`],
    ["/mcp/sentry", `${ORIGIN}/mcp/sentry`],
    ["/mcp/sentry/backend/", `${ORIGIN}/mcp/sentry/backend`],
  ])("names %s as %s", (path, expected) => {
    expect(canonicalMcpResource(ORIGIN, path)).toBe(expected);
  });

  it.each(["/", "/mcpx", "/mcp/a/b/c", "/oauth/token"])(
    "names no resource for %s",
    (path) => {
      expect(canonicalMcpResource(ORIGIN, path)).toBeUndefined();
    },
  );
});

describe("toProviderResource", () => {
  it.each([
    `${ORIGIN}/mcp`,
    `${ORIGIN}/mcp/`,
    `${ORIGIN}/mcp?utm_source=plugin`,
    `${ORIGIN}/mcp/sentry?codemode=false`,
    `${ORIGIN}/mcp/sentry/backend`,
    ORIGIN,
    `${ORIGIN}/`,
  ])("maps %s to the provider resource", (value) => {
    expect(toProviderResource(value, REQUEST_URL)).toBe(`${ORIGIN}/mcp`);
  });

  it.each([
    "https://attacker.example/mcp",
    `${ORIGIN}/oauth/token`,
    `${ORIGIN}/mcp/a/b/c`,
    `${ORIGIN}/mcp#fragment`,
    `${ORIGIN}/mcp/%2e%2e/admin`,
    "not a url",
  ])("leaves %s for the provider to reject", (value) => {
    expect(toProviderResource(value, REQUEST_URL)).toBe(value);
  });
});

describe("withProviderResource", () => {
  it("rewrites the resource of an authorization request", async () => {
    const url = new URL(`${ORIGIN}/oauth/authorize`);
    url.searchParams.set("client_id", "client");
    url.searchParams.set("resource", `${ORIGIN}/mcp/sentry?utm_source=plugin`);

    const rewritten = await withProviderResource(new Request(url));

    const params = new URL(rewritten.url).searchParams;
    expect(params.getAll("resource")).toEqual([`${ORIGIN}/mcp`]);
    expect(params.get("client_id")).toBe("client");
  });

  it("rewrites the resource of a token request and keeps the other fields", async () => {
    const request = new Request(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: "user:grant:secret",
        resource: `${ORIGIN}/mcp/sentry/`,
      }).toString(),
    });

    const rewritten = await withProviderResource(request);

    const body = new URLSearchParams(await rewritten.text());
    expect(body.getAll("resource")).toEqual([`${ORIGIN}/mcp`]);
    expect(body.get("grant_type")).toBe("refresh_token");
    expect(body.get("refresh_token")).toBe("user:grant:secret");
  });

  it("returns a request without a resource unchanged", async () => {
    const request = new Request(`${ORIGIN}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=refresh_token&refresh_token=user%3Agrant%3Asecret",
    });

    expect(await withProviderResource(request)).toBe(request);
  });
});
