import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@sentry/core", () => ({
  captureException: vi.fn(() => "mock-event-id"),
  captureMessage: vi.fn(() => "mock-event-id"),
  logger: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
  },
  withScope: vi.fn(
    (
      callback: (scope: {
        setContext: ReturnType<typeof vi.fn>;
        setTag: ReturnType<typeof vi.fn>;
        addAttachment: ReturnType<typeof vi.fn>;
      }) => unknown,
    ) =>
      callback({
        setContext: vi.fn(),
        setTag: vi.fn(),
        addAttachment: vi.fn(),
      }),
  ),
}));

import { captureException, captureMessage } from "@sentry/core";
import { logIssue } from "./logging";

describe("logIssue fingerprint and tags", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("passes fingerprint and tags to captureException", () => {
    const error = new Error("upstream failed");
    logIssue(error, {
      fingerprint: ["api-server-error", "502"],
      tags: { api_error_status: "502" },
    });

    expect(captureException).toHaveBeenCalledWith(
      error,
      expect.objectContaining({
        fingerprint: ["api-server-error", "502"],
        tags: { api_error_status: "502" },
        level: "error",
      }),
    );
  });

  it("passes fingerprint and tags to captureMessage", () => {
    logIssue("upstream failed", {
      fingerprint: ["oauth-token-exchange", "invalid_grant"],
      tags: { oauth_error: "invalid_grant" },
    });

    expect(captureMessage).toHaveBeenCalledWith(
      "upstream failed",
      expect.objectContaining({
        fingerprint: ["oauth-token-exchange", "invalid_grant"],
        tags: { oauth_error: "invalid_grant" },
        level: "error",
      }),
    );
  });

  it("omits fingerprint and tags when not provided", () => {
    const error = new Error("plain");
    logIssue(error);

    expect(captureException).toHaveBeenCalledWith(
      error,
      expect.objectContaining({ level: "error" }),
    );
    const [, options] = vi.mocked(captureException).mock.calls[0] as [
      unknown,
      Record<string, unknown>,
    ];
    expect(options).not.toHaveProperty("fingerprint");
    expect(options).not.toHaveProperty("tags");
  });
});
