import { describe, expect, it } from "vitest";
import type { McpMergedArgs } from "../../../src/lib/mcp/args.js";
import { finalizeMcpConfig } from "../../../src/lib/mcp/config.js";
import { ValidationError } from "../../../src/lib/errors.js";

function finalize(input: Partial<McpMergedArgs>) {
  return finalizeMcpConfig({
    agentProviderFromFlag: false,
    insecureHttp: false,
    allAccess: false,
    experimental: false,
    ...input,
  });
}

/** Whether the config grants `id`, including names that are not access. */
function grants(cfg: ReturnType<typeof finalize>, id: string): boolean {
  const granted: ReadonlySet<string> = cfg.finalAccess;
  return granted.has(id);
}

describe("finalizeMcpConfig", () => {
  it("normalizes host from URL", () => {
    const cfg = finalize({
      url: "https://sentry.example.com",
    });
    expect(cfg.sentryHost).toBe("sentry.example.com");
    expect(cfg.sentryProtocol).toBe("https");
  });

  it("uses http protocol for self-hosted hosts when --insecure-http is enabled", () => {
    const cfg = finalize({
      host: "sentry.internal:9000",
      insecureHttp: true,
    });
    expect(cfg.sentryHost).toBe("sentry.internal:9000");
    expect(cfg.sentryProtocol).toBe("http");
  });

  it("accepts valid OpenAI base URL", () => {
    const cfg = finalize({
      openaiBaseUrl: "https://api.proxy.example/v1",
    });
    expect(cfg.openaiBaseUrl).toBe(
      new URL("https://api.proxy.example/v1").toString(),
    );
  });

  it("rejects invalid OpenAI base URL", () => {
    expect(() =>
      finalize({
        openaiBaseUrl: "ftp://example.com",
      }),
    ).toThrow(/OPENAI base URL must use http or https scheme/);
  });

  it("accepts azure-openai as a valid explicit provider", () => {
    const cfg = finalize({
      agentProvider: "azure-openai",
    });
    expect(cfg.agentProvider).toBe("azure-openai");
  });

  it("accepts openrouter as a valid explicit provider", () => {
    const cfg = finalize({
      agentProvider: "openrouter",
    });
    expect(cfg.agentProvider).toBe("openrouter");
  });

  it("rejects invalid explicit provider values", () => {
    expect(() =>
      finalize({
        agentProvider: "bad-provider",
      }),
    ).toThrow(/Must be "openai", "azure-openai", "anthropic", or "openrouter"/);
  });

  it("throws on non-https URL", () => {
    expect(() => finalize({ url: "http://bad" })).toThrow(
      /must be a full HTTPS URL/,
    );
  });

  it("throws when --insecure-http is used with --url", () => {
    expect(() =>
      finalize({
        url: "https://sentry.example.com",
        insecureHttp: true,
      }),
    ).toThrow(/cannot be used with --url/);
  });

  it("surfaces the --insecure-http + --url conflict before URL validation", () => {
    // Even with a non-HTTPS --url, the --insecure-http conflict should win
    // so the user gets the actionable guidance rather than the generic
    // "must be a full HTTPS URL" error.
    expect(() =>
      finalize({
        url: "http://sentry.internal:9000",
        insecureHttp: true,
      }),
    ).toThrow(/cannot be used with --url/);
  });

  it.each(["sentry.io", "example.my.sentry.io"])(
    "throws when --insecure-http targets %s",
    (host) => {
      expect(() =>
        finalize({
          host,
          insecureHttp: true,
        }),
      ).toThrow(/only supported for self-hosted Sentry hosts/);
    },
  );

  // Access tests
  it("throws on invalid access", () => {
    expect(() =>
      finalize({
        access: "invalid-access",
      }),
    ).toThrow(/Invalid access provided: invalid-access/);
  });

  it("validates multiple access and reports all invalid ones", () => {
    expect(() =>
      finalize({
        access: "inspect,invalid1,triage,invalid2",
      }),
    ).toThrow(/Invalid access provided: invalid1, invalid2/);
  });

  it("resolves valid access in override mode (--access)", () => {
    const cfg = finalize({
      access: "inspect,triage",
    });
    expect(cfg.finalAccess.has("inspect")).toBe(true);
    expect(cfg.finalAccess.has("triage")).toBe(true);
    expect(cfg.finalAccess.size).toBe(2);
    // Should not include defaults
    expect(cfg.finalAccess.has("docs")).toBe(false);
  });

  it("allows explicit legacy docs access grants", () => {
    const cfg = finalize({
      access: "docs",
    });
    expect(cfg.finalAccess).toEqual(new Set(["docs"]));
  });

  it("throws on legacy preprod access in stdio", () => {
    expect(() =>
      finalize({
        access: "preprod",
      }),
    ).toThrow(/Invalid access provided: preprod/);
  });

  it("throws on empty access after validation", () => {
    expect(() =>
      finalize({
        access: "invalid1,invalid2",
      }),
    ).toThrow(/Invalid access provided/);
  });

  it("grants all active access when no access specified", () => {
    const cfg = finalize({});
    expect(cfg.finalAccess.size).toBe(5);
    expect(cfg.finalAccess.has("inspect")).toBe(true);
    expect(cfg.finalAccess.has("triage")).toBe(true);
    expect(cfg.finalAccess.has("project-management")).toBe(true);
    expect(cfg.finalAccess.has("seer")).toBe(true);
    expect(cfg.finalAccess.has("docs")).toBe(false);
    expect(cfg.finalAccess.has("snapshots")).toBe(true);
    expect(grants(cfg, "preprod")).toBe(false);
  });

  it("grants all active access with --all-access", () => {
    const cfg = finalize({
      allAccess: true,
    });
    expect(cfg.finalAccess.size).toBe(5);
    expect(cfg.finalAccess.has("inspect")).toBe(true);
    expect(cfg.finalAccess.has("triage")).toBe(true);
    expect(cfg.finalAccess.has("project-management")).toBe(true);
    expect(cfg.finalAccess.has("seer")).toBe(true);
    expect(cfg.finalAccess.has("docs")).toBe(false);
    expect(grants(cfg, "preprod")).toBe(false);
  });

  // Self-hosted defaults
  it("keeps seer in the default set for regional sentry.io hosts", () => {
    const cfg = finalize({
      host: "us.sentry.io",
    });
    expect(cfg.finalAccess.has("seer")).toBe(true);
  });

  it("excludes seer from the default set on self-hosted hosts", () => {
    const cfg = finalize({
      host: "sentry.example.com",
    });
    expect(cfg.finalAccess.has("seer")).toBe(false);
    expect(cfg.finalAccess.has("inspect")).toBe(true);
    expect(cfg.finalAccess.has("triage")).toBe(true);
    expect(cfg.finalAccess.has("project-management")).toBe(true);
    expect(cfg.finalAccess.size).toBe(4);
  });

  it("excludes seer from the default set when self-hosted host comes from --url", () => {
    const cfg = finalize({
      url: "https://sentry.example.com",
    });
    expect(cfg.sentryHost).toBe("sentry.example.com");
    expect(cfg.finalAccess.has("seer")).toBe(false);
  });

  it("grants seer on self-hosted hosts when requested with --access", () => {
    const cfg = finalize({
      host: "sentry.example.com",
      access: "inspect,seer",
    });
    expect(cfg.finalAccess).toEqual(new Set(["inspect", "seer"]));
  });

  it("grants seer on self-hosted hosts with --all-access", () => {
    const cfg = finalize({
      host: "sentry.example.com",
      allAccess: true,
    });
    expect(cfg.finalAccess.has("seer")).toBe(true);
    expect(cfg.finalAccess.size).toBe(5);
  });

  it("does not fail when --disable-access=seer is used on a self-hosted host", () => {
    const cfg = finalize({
      host: "sentry.example.com",
      disableAccess: "seer",
    });
    expect(cfg.finalAccess.has("seer")).toBe(false);
    expect(cfg.finalAccess.size).toBe(4);
  });

  it("rejects combining --all-access with --access", () => {
    expect(() =>
      finalize({
        allAccess: true,
        access: "inspect",
      }),
    ).toThrow(/--all-access cannot be combined with --access/);
  });

  // --disable-access tests
  it("removes disabled access from default active-access set", () => {
    const cfg = finalize({
      disableAccess: "seer",
    });
    expect(cfg.finalAccess.has("seer")).toBe(false);
    expect(cfg.finalAccess.size).toBe(4);
    expect(cfg.finalAccess.has("inspect")).toBe(true);
    expect(cfg.finalAccess.has("triage")).toBe(true);
    expect(cfg.finalAccess.has("project-management")).toBe(true);
    expect(cfg.finalAccess.has("docs")).toBe(false);
    expect(grants(cfg, "preprod")).toBe(false);
  });

  it("removes disabled access when combined with --access", () => {
    const cfg = finalize({
      access: "inspect,triage,seer",
      disableAccess: "seer",
    });
    expect(cfg.finalAccess.has("seer")).toBe(false);
    expect(cfg.finalAccess.size).toBe(2);
    expect(cfg.finalAccess.has("inspect")).toBe(true);
    expect(cfg.finalAccess.has("triage")).toBe(true);
  });

  it("throws on invalid access names in --disable-access", () => {
    expect(() =>
      finalize({
        disableAccess: "invalid-access",
      }),
    ).toThrow(/--disable-access provided: invalid-access/);
  });

  it("throws when all access would be disabled", () => {
    expect(() =>
      finalize({
        access: "seer",
        disableAccess: "seer",
      }),
    ).toThrow(/All access has been disabled/);
  });

  it("supports multiple comma-separated disabled access", () => {
    const cfg = finalize({
      disableAccess: "seer,docs",
    });
    expect(cfg.finalAccess.has("seer")).toBe(false);
    expect(cfg.finalAccess.has("docs")).toBe(false);
    expect(cfg.finalAccess.size).toBe(4);
  });

  it("silently ignores disabling an access not in the active set", () => {
    const cfg = finalize({
      access: "inspect,triage",
      disableAccess: "seer",
    });
    expect(cfg.finalAccess.size).toBe(2);
    expect(cfg.finalAccess.has("inspect")).toBe(true);
    expect(cfg.finalAccess.has("triage")).toBe(true);
  });

  it("reports invalid input as a CLI validation error", () => {
    expect(() => finalize({ url: "http://bad" })).toThrow(ValidationError);
    expect(() => finalize({ access: "nope" })).toThrow(ValidationError);
  });

  it("keeps the static token, constraints, and embedded agent settings", () => {
    const cfg = finalize({
      mcpUrl: "https://mcp.example.com",
      openaiModel: "gpt-test",
      anthropicBaseUrl: "https://anthropic.example.com",
      anthropicModel: "claude-test",
      agentProvider: "Anthropic",
      agentProviderFromFlag: true,
      experimental: true,
      organizationSlug: "acme",
      projectSlug: "web",
    });
    expect(cfg).toMatchObject({
      mcpUrl: "https://mcp.example.com",
      openaiModel: "gpt-test",
      anthropicBaseUrl: "https://anthropic.example.com/",
      anthropicModel: "claude-test",
      agentProvider: "anthropic",
      agentProviderFromFlag: true,
      experimental: true,
      organizationSlug: "acme",
      projectSlug: "web",
    });
  });
});
