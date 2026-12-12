import { describe, expect, it } from "vitest";
import { resolveClientProvenance } from "./client-provenance";

const serverOrigin = "https://mcp.sentry.dev";

function resolve(redirectUri: string | null, clientName?: string) {
  return resolveClientProvenance({ redirectUri, clientName, serverOrigin });
}

describe("resolveClientProvenance", () => {
  it.each([
    ["https://claude.ai/api/mcp/auth_callback", "Claude", "claude.ai"],
    [
      "https://chatgpt.com/connector_platform_oauth_redirect",
      "ChatGPT",
      "chatgpt.com",
    ],
    ["https://vscode.dev/redirect", "Visual Studio Code", "vscode.dev"],
    [
      "https://mcp.sentry.dev/api/auth/callback",
      "Sentry MCP",
      "mcp.sentry.dev",
    ],
  ])("treats %s as known", (redirectUri, name, redirectHost) => {
    expect(resolve(redirectUri, "Anything")).toEqual({
      kind: "known",
      name,
      redirectHost,
    });
  });

  it.each([
    "https://vscode.dev/redirect?url=https://attacker.example",
    "https://claude.ai/api/mcp/auth_callback/extra",
    "https://claude.ai.attacker.example/api/mcp/auth_callback",
    "https://mcp.sentry.dev/other",
  ])("does not treat a near match %s as known", (redirectUri) => {
    expect(resolve(redirectUri).kind).toBe("unverified");
  });

  it.each([
    "http://127.0.0.1:33418/callback",
    "http://localhost:3118/callback",
    "http://[::1]:8080/callback",
    "cursor://anysphere.cursor-retrieval/oauth/callback",
  ])("treats %s as local", (redirectUri) => {
    expect(resolve(redirectUri, "Sentry Helper")).toEqual({ kind: "local" });
  });

  it("names the redirect host of an unverified client", () => {
    expect(
      resolve(
        "https://attacker.example/oauth/callback",
        "Sentry Verification Integration",
      ),
    ).toEqual({
      kind: "unverified",
      redirectHost: "attacker.example",
      nameMentionsSentry: true,
    });
  });

  it("treats a missing or unparseable redirect URI as unverified", () => {
    expect(resolve(null).kind).toBe("unverified");
    expect(resolve("not a url").kind).toBe("unverified");
  });
});

describe("Sentry name claims", () => {
  const mentionsSentry = (clientName: string | undefined) => {
    const provenance = resolve("https://example.com/callback", clientName);
    return provenance.kind === "unverified" && provenance.nameMentionsSentry;
  };

  it.each([
    "Sentry Verification Integration",
    "S.e.n.t.r.y helper",
    "ＳＥＮＴＲＹ",
    "my-sentry-bot",
  ])("flags %s", (name) => {
    expect(mentionsSentry(name)).toBe(true);
  });

  it.each(["Claude Code", "Cursor", "", undefined])(
    "does not flag %s",
    (name) => {
      expect(mentionsSentry(name)).toBe(false);
    },
  );
});
