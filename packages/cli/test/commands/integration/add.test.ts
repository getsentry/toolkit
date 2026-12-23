/**
 * Integration Add Command Tests
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  addCommand,
  parseIntegrationAddArguments,
} from "../../../src/commands/integration/add.js";

vi.mock("../../../src/lib/api-client.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/api-client.js")>();
  return {
    ...actual,
    createGithubInstallSession: vi.fn(),
    getGithubInstallSession: vi.fn(),
  };
});
vi.mock("../../../src/lib/resolve-target.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/resolve-target.js")>();
  return { ...actual, resolveOrg: vi.fn() };
});
vi.mock("../../../src/lib/scope-recovery.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/scope-recovery.js")>();
  return { ...actual, ensureScopesForAction: vi.fn() };
});
vi.mock("../../../src/lib/detect-agent.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/detect-agent.js")>();
  return { ...actual, detectAgent: vi.fn() };
});
vi.mock("../../../src/lib/git.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../src/lib/git.js")>();
  return { ...actual, getRemoteUrl: vi.fn() };
});
vi.mock("../../../src/lib/browser.js", () => ({ openBrowser: vi.fn() }));
vi.mock("../../../src/lib/clipboard.js", () => ({
  setupCopyKeyListener: vi.fn(),
}));
// Fake timers don't cover node:timers/promises.
vi.mock("node:timers/promises", () => ({
  setTimeout: (ms: number) =>
    new Promise((resolve) => {
      globalThis.setTimeout(resolve, ms);
    }),
}));
vi.mock("node:tty", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:tty")>();
  return { ...actual, isatty: vi.fn() };
});

import { isatty } from "node:tty";
import {
  createGithubInstallSession,
  getGithubInstallSession,
  type GithubInstallSessionState,
} from "../../../src/lib/api-client.js";
import { openBrowser } from "../../../src/lib/browser.js";
import { setupCopyKeyListener } from "../../../src/lib/clipboard.js";
import { detectAgent } from "../../../src/lib/detect-agent.js";
import {
  ApiError,
  AuthError,
  ContextError,
  EXIT,
  HostScopeError,
  OutputError,
  RateLimitError,
  TimeoutError,
  ValidationError,
} from "../../../src/lib/errors.js";
import { getRemoteUrl } from "../../../src/lib/git.js";
import { resolveOrg } from "../../../src/lib/resolve-target.js";
import {
  ensureScopesForAction,
  runWithScopeRecovery,
} from "../../../src/lib/scope-recovery.js";
import { shouldAutoAuth } from "../../../src/lib/auto-auth.js";
import { logger, setLogLevel } from "../../../src/lib/logger.js";
import type { Writer } from "../../../src/types/index.js";
import { loadCommand, useEnvSandbox, useTestConfigDir } from "../../helpers.js";

const NOW = new Date("2026-12-15T12:00:00Z");
const MINUTE_MS = 60_000;
const INSTALL_URL = "https://sentry.io/extensions/github/install-sessions/s1/";

const session = {
  id: "s1",
  installUrl: INSTALL_URL,
  userCode: "ABCD-EFGH",
};

function state(
  status: GithubInstallSessionState["status"],
  fields: Partial<GithubInstallSessionState> = {},
): GithubInstallSessionState {
  return {
    status,
    integrationId: null,
    githubAccount: null,
    detail: null,
    ...fields,
  };
}

const completed = state("completed", {
  integrationId: "42",
  githubAccount: "acme",
});

describe("parseIntegrationAddArguments", () => {
  test.each([
    [["github"], {}],
    [["GitHub", "my-org/"], { org: "my-org" }],
    [["github", "my-org"], { org: "my-org" }],
  ])("parses %j", (args, org) => {
    expect(parseIntegrationAddArguments(args)).toEqual({
      provider: "github",
      org,
    });
  });

  test("requires a provider", () => {
    expect(() => parseIntegrationAddArguments([])).toThrow(ContextError);
  });

  test.each([["gitlab"], ["my-org/"]])("rejects provider %s", (provider) => {
    expect(() => parseIntegrationAddArguments([provider])).toThrow(
      `Can't add '${provider}': only github can be connected from the CLI`,
    );
  });

  test("rejects a project and extra arguments", () => {
    expect(() =>
      parseIntegrationAddArguments(["github", "my-org/web"]),
    ).toThrow("this takes no project");
    expect(() =>
      parseIntegrationAddArguments(["github", "my-org", "web"]),
    ).toThrow(ValidationError);
  });
});

describe("integration add", () => {
  useTestConfigDir("integration-add-");
  useEnvSandbox(["SENTRY_HOST", "SENTRY_URL", "SENTRY_PLAIN_OUTPUT"]);

  let stderr: string;
  let stdout: string;
  let stderrSpy: { mockRestore: () => void };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    process.env["SENTRY_PLAIN_OUTPUT"] = "1";
    stderr = "";
    stdout = "";
    stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderr += String(chunk);
        return true;
      });
    vi.mocked(resolveOrg).mockResolvedValue({ org: "my-org" });
    vi.mocked(ensureScopesForAction).mockResolvedValue("ready");
    vi.mocked(detectAgent).mockReturnValue({ name: "claude" });
    vi.mocked(isatty).mockReturnValue(false);
    vi.mocked(openBrowser).mockResolvedValue(true);
    vi.mocked(setupCopyKeyListener).mockReturnValue(() => {});
    vi.mocked(createGithubInstallSession).mockResolvedValue(session);
    vi.mocked(getGithubInstallSession).mockResolvedValue(completed);
  });

  afterEach(() => {
    stderrSpy.mockRestore();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  /** Start the command; `done` settles to its error, or undefined. */
  async function start(
    flags: Record<string, unknown> = {},
    args: string[] = ["github", "my-org/"],
  ): Promise<{ done: Promise<unknown> }> {
    const func = await loadCommand(addCommand);
    const context = {
      stdout: {
        write: vi.fn<Writer["write"]>((chunk) => {
          stdout += String(chunk);
          return true;
        }),
      },
      stderr: { write: vi.fn<Writer["write"]>(() => true) },
      cwd: "/tmp",
    };
    const done = func
      .call(
        context as never,
        { json: false, "github-org": "acme", ...flags },
        ...args,
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    return { done };
  }

  /** Run the command, moving time on until it ends. */
  async function run(
    flags?: Record<string, unknown>,
    args?: string[],
  ): Promise<unknown> {
    const { done } = await start(flags, args);
    const progress = { ended: false };
    void done.then(() => {
      progress.ended = true;
    });
    for (let i = 0; i < 3000 && !progress.ended; i++) {
      // oxlint-disable-next-line no-await-in-loop -- each step fires the timers the previous one set
      await vi.advanceTimersByTimeAsync(1000);
    }
    return await done;
  }

  /** Wait until the command shows the link and starts waiting. */
  async function linkShown(): Promise<void> {
    await vi.waitFor(() => {
      expect(stderr).toContain("Waiting for approval");
    });
  }

  test("shows the link and code before the install ends, then the result", async () => {
    vi.mocked(getGithubInstallSession).mockResolvedValue(state("pending"));
    const { done } = await start();
    await linkShown();

    expect(stderr).toContain(INSTALL_URL);
    expect(stderr).toContain("ABCD-EFGH");
    expect(stderr).toContain("ask the user to open the URL");
    expect(stderr).toContain("Only approve if the code on the page matches.");
    expect(getGithubInstallSession).not.toHaveBeenCalled();
    // An agent relays the link: the person may be on another machine.
    expect(openBrowser).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(6000);
    expect(getGithubInstallSession).toHaveBeenCalledTimes(2);
    expect(getGithubInstallSession).toHaveBeenCalledWith("my-org", "s1");

    vi.mocked(getGithubInstallSession).mockResolvedValue(completed);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await done).toBeUndefined();
    expect(stdout).toContain("acme");
    expect(stdout).toContain("42");
  });

  test("opens the browser for a person at a terminal and still prints the URL", async () => {
    vi.mocked(detectAgent).mockReturnValue(undefined);
    vi.mocked(isatty).mockReturnValue(true);

    expect(await run()).toBeUndefined();
    expect(openBrowser).toHaveBeenCalledWith(INSTALL_URL);
    expect(stderr).toContain(INSTALL_URL);
    expect(stderr).toContain(
      "Approve connecting the GitHub account acme to the Sentry organization my-org",
    );
  });

  test("sends the GitHub account and names both sides to an agent", async () => {
    await run({ "github-org": "some-user" });
    expect(createGithubInstallSession).toHaveBeenCalledWith(
      "my-org",
      "some-user",
    );
    expect(stderr).toContain(
      "connect the GitHub account some-user to the Sentry organization my-org",
    );
  });

  test.each([
    ["acme", true],
    ["octo-user", true],
    ["octo_corp", true],
    ["acme/web", false],
    ["https://github.com/acme", false],
  ])("--github-org %s is accepted: %s", (value, accepted) => {
    const { flags } = addCommand.parameters as unknown as {
      flags: Record<"github-org", { parse: (input: string) => string }>;
    };
    const { parse } = flags["github-org"];
    if (accepted) {
      expect(parse(value)).toBe(value);
    } else {
      expect(() => parse(value)).toThrow(ValidationError);
    }
  });

  describe("without --github-org", () => {
    const missing = { "github-org": undefined };

    test("fails before any request and says what to pass", async () => {
      vi.mocked(getRemoteUrl).mockReturnValue(undefined);
      const error = await run(missing);
      expect(error).toBeInstanceOf(ContextError);
      const message = (error as ContextError).format();
      expect(message).toContain("--github-org <login>");
      expect(message).toContain(
        "GitHub organization or personal account that owns the repository",
      );
      expect(resolveOrg).not.toHaveBeenCalled();
      expect(ensureScopesForAction).not.toHaveBeenCalled();
      expect(createGithubInstallSession).not.toHaveBeenCalled();
    });

    test.each([
      "git@github.com:octo/web.git",
      "https://github.com/octo/web",
      "ssh://git@github.com/octo/web.git",
    ])("suggests the owner of %s but doesn't use it", async (url) => {
      vi.mocked(getRemoteUrl).mockReturnValue(url);
      const error = await run(missing);
      expect((error as ContextError).format()).toContain(
        "integration add github my-org/ --github-org octo",
      );
      expect(createGithubInstallSession).not.toHaveBeenCalled();
    });

    test.each([
      "git@gitlab.com:octo/web.git",
      "https://notgithub.com/octo/web",
      "https://github.com.example/octo/web",
    ])("suggests nobody for %s", async (url) => {
      vi.mocked(getRemoteUrl).mockReturnValue(url);
      const error = await run(missing);
      expect((error as ContextError).format()).not.toContain("octo");
    });
  });

  test.each([
    ["by field", '{"githubOrg":["Enter a valid login."]}'],
    ["as plain text", "Enter a valid login."],
  ])("shows the server's reason for a 400, sent %s", async (_, detail) => {
    vi.mocked(createGithubInstallSession).mockRejectedValue(
      new ApiError("API request failed: 400", 400, detail),
    );
    const error = await run();
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).message).toMatch(
      /connect GitHub: Enter a valid login\.$/,
    );
  });

  test.each([
    ["denied", "denied in the browser"],
    ["needs_owner_approval", "--github-org acme"],
    ["failed", "integration list my-org/ --fresh"],
    ["expired", "integration list my-org/ --fresh"],
  ] as const)("exits non-zero when %s", async (status, message) => {
    vi.mocked(getGithubInstallSession).mockResolvedValue(
      state(status, { detail: "Something specific." }),
    );

    const error = await run();
    expect(error).toBeInstanceOf(OutputError);
    expect((error as OutputError).exitCode).toBe(EXIT.OUTPUT_ERROR);
    expect(stdout).toContain(message);
    expect(stdout).toContain("Something specific.");
    expect(stderr).not.toContain("not connected");
  });

  test("leaves expiry to the server, whatever this machine's clock says", async () => {
    vi.setSystemTime(new Date("2031-01-01T00:00:00Z"));
    vi.mocked(getGithubInstallSession)
      .mockResolvedValueOnce(state("pending"))
      .mockResolvedValueOnce(state("pending"));

    expect(await run()).toBeUndefined();
    expect(getGithubInstallSession).toHaveBeenCalledTimes(3);
  });

  test("stops with an unknown result when the server stays pending", async () => {
    vi.mocked(getGithubInstallSession).mockResolvedValue(state("pending"));

    const error = await run({ json: true });
    expect(error).toBeInstanceOf(TimeoutError);
    expect((error as TimeoutError).format()).toContain("link may still work");
    expect(stdout).toBe("");
    const waited = Date.now() - NOW.getTime();
    expect(waited).toBeGreaterThan(34 * MINUTE_MS);
    expect(waited).toBeLessThan(36 * MINUTE_MS);
  });

  /** Answer `pending` for 29 minutes, then fail for `outageMs`, then `last`. */
  function failAroundExpiry(
    outageMs: number,
    last: GithubInstallSessionState,
  ): void {
    const failFrom = NOW.getTime() + 29 * MINUTE_MS;
    vi.mocked(getGithubInstallSession).mockImplementation(async () => {
      const now = Date.now();
      if (now < failFrom) {
        return state("pending");
      }
      if (now < failFrom + outageMs) {
        throw new TypeError("fetch failed");
      }
      return last;
    });
  }

  test("an outage across the expiry keeps polling for the real result", async () => {
    failAroundExpiry(100_000, completed);
    expect(await run({ json: true })).toBeUndefined();
    expect(JSON.parse(stdout)).toMatchObject({ status: "completed" });
  });

  test("a long outage across the expiry is an error, not expired", async () => {
    failAroundExpiry(60 * MINUTE_MS, completed);
    const error = await run({ json: true });
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).format()).toContain("result is unknown");
    expect(stdout).toBe("");
  });

  test("JSON mode writes only the result to stdout", async () => {
    expect(await run({ json: true })).toBeUndefined();
    expect(JSON.parse(stdout)).toEqual({
      org: "my-org",
      provider: "github",
      githubOrg: "acme",
      status: "completed",
      integrationId: "42",
      githubAccount: "acme",
      detail: null,
    });
    expect(stderr).toContain(INSTALL_URL);
    expect(stderr).toContain("ABCD-EFGH");
  });

  test.each([
    ["a network error", new TypeError("fetch failed")],
    ["a 429", new RateLimitError("/x/", 5000)],
    ["a 502", new ApiError("Bad gateway", 502)],
    ["a failed token refresh", new ApiError("Cannot connect to Sentry", 0)],
    ["a page that isn't JSON", new ApiError("Invalid JSON", 200)],
  ])("keeps polling after %s", async (_name, error) => {
    vi.mocked(getGithubInstallSession).mockRejectedValueOnce(error);

    expect(await run()).toBeUndefined();
    expect(getGithubInstallSession).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["a 404", new ApiError("Not found", 404)],
    ["a 403", new ApiError("Forbidden", 403)],
    ["a 401", new ApiError("Unauthorized", 401)],
    ["an expired login", new AuthError("expired")],
  ])(
    "stops on %s without running the command again",
    async (_name, pollError) => {
      vi.mocked(getGithubInstallSession).mockRejectedValue(pollError);
      const login = vi.fn<() => Promise<null>>();
      let error: unknown;
      await runWithScopeRecovery(
        async () => {
          const thrown = await run();
          if (thrown instanceof Error) {
            throw thrown;
          }
        },
        [],
        login,
        {
          assertTrustedHost: () => {},
          getAuthScopes: async () => [],
          getAuthSource: () => "oauth",
          inputIsTty: () => true,
          promptsAllowed: () => true,
          write: () => {},
        },
      ).catch((thrown: unknown) => {
        error = thrown;
      });

      expect(error).toBeInstanceOf(ApiError);
      const message = (error as ApiError).format();
      expect(message).toContain(pollError.message);
      expect(message).toContain("integration list my-org/ --fresh");
      expect(login).not.toHaveBeenCalled();
      expect(shouldAutoAuth(error, () => true)).toBe(false);
      expect(createGithubInstallSession).toHaveBeenCalledTimes(1);
      expect(getGithubInstallSession).toHaveBeenCalledTimes(1);
    },
  );

  test.each(["error", "warn", "info"])(
    "shows the link and code at log level %s",
    async (level) => {
      const previous = logger.level;
      setLogLevel(level === "error" ? 0 : level === "warn" ? 1 : 3);
      try {
        expect(await run()).toBeUndefined();
      } finally {
        setLogLevel(previous);
      }
      expect(stderr.split(INSTALL_URL)).toHaveLength(2);
      expect(stderr).toContain("ABCD-EFGH");
      expect(stderr).toContain("Only approve if the code on the page matches.");
    },
  );

  test("tells an agent how to wait", async () => {
    await run();
    expect(stderr).toContain("up to 30 minutes");
    expect(stderr).toContain("in the background or without a timeout");
    expect(stderr).toContain("the link still works");
    expect(stderr).toContain("integration list my-org/ --fresh");
  });

  test("strips control and bidi characters from server text", async () => {
    vi.mocked(getGithubInstallSession).mockResolvedValue(
      state("failed", { detail: "No\u001b[2J \u202eacc\u0007ess" }),
    );
    await run();
    expect(stdout).toContain("No access");
  });

  test.each([
    "https://evil.example/extensions/github/install-sessions/s1/",
    "https://sentry.io.evil.example/",
    "http://sentry.io/extensions/github/install-sessions/s1/",
    "https://sentry.io@evil.example/",
    "javascript:alert(1)",
    "file:///etc/passwd",
    "not a url",
    "https://sentry.io/",
    "https://sentry.io/extensions/github/install-sessions/s1",
    "https://sentry.io/extensions/github/install-sessions/s1/confirm/",
    "https://sentry.io/extensions/github/install-sessions/../../../logout/",
    "https://sentry.io/extensions/github/install-sessions/s%2F1/",
    "https://sentry.io/x/extensions/github/install-sessions/s1/",
    "https://sentry.io/extensions/github/install-sessions/s1/?next=x",
  ])("refuses the link %s", async (installUrl) => {
    vi.mocked(createGithubInstallSession).mockResolvedValue({
      ...session,
      installUrl,
    });
    vi.mocked(detectAgent).mockReturnValue(undefined);
    vi.mocked(isatty).mockReturnValue(true);

    expect(await run()).toBeInstanceOf(HostScopeError);
    expect(openBrowser).not.toHaveBeenCalled();
    expect(stderr).not.toContain("ABCD-EFGH");
    expect(getGithubInstallSession).not.toHaveBeenCalled();
  });

  test.each(["http://dev.getsentry.net:8000", "https://acme.example/sentry/"])(
    "accepts a link on the self-hosted server %s",
    async (host) => {
      process.env["SENTRY_HOST"] = host;
      const installUrl = `${host.replace(/\/$/, "")}/extensions/github/install-sessions/s-_1/`;
      vi.mocked(createGithubInstallSession).mockResolvedValue({
        ...session,
        installUrl,
      });

      expect(await run()).toBeUndefined();
      expect(stderr).toContain(installUrl);
    },
  );

  test("explains a 404 as not enabled or not supported", async () => {
    vi.mocked(createGithubInstallSession).mockRejectedValue(
      new ApiError("Not found", 404),
    );

    const error = await run();
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).format()).toContain("isn't enabled");
    expect((error as ApiError).format()).toContain("doesn't support it yet");
    expect((error as ApiError).format()).toContain("/settings/integrations/");
  });

  test("asks for org:integrations and stops when it is declined", async () => {
    vi.mocked(ensureScopesForAction).mockResolvedValue("declined");

    expect(await run()).toBeInstanceOf(AuthError);
    expect(ensureScopesForAction).toHaveBeenCalledWith(
      ["org:integrations"],
      "Connecting GitHub",
      expect.any(Function),
    );
    expect(createGithubInstallSession).not.toHaveBeenCalled();
  });

  test("explains a 403 when the login could not be elevated", async () => {
    vi.mocked(ensureScopesForAction).mockResolvedValue("unavailable");
    vi.mocked(createGithubInstallSession).mockRejectedValue(
      new ApiError("Forbidden", 403),
    );

    const error = await run({ json: true });
    expect((error as ApiError).detail).toContain("skipped with --json");
  });
});
