/**
 * Tests for interactive login flow.
 *
 * - buildDeviceFlowDisplay: extracted display logic (pure function)
 * - runInteractiveLogin: full OAuth device flow with mocked dependencies
 *
 * Uses SENTRY_PLAIN_OUTPUT=1 to get predictable raw markdown output
 * (no ANSI codes) for string assertions.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
  type MockInstance,
} from "vitest";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as browser from "../../src/lib/browser.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as clipboard from "../../src/lib/clipboard.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as dbInstance from "../../src/lib/db/index.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as dbUser from "../../src/lib/db/user.js";
import {
  buildDeviceFlowDisplay,
  runInteractiveLogin,
  showApprovalLink,
} from "../../src/lib/interactive-login.js";
import {
  logger,
  type LogLevelName,
  parseLogLevel,
  setLogLevel,
} from "../../src/lib/logger.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as oauth from "../../src/lib/oauth.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as qrcode from "../../src/lib/qrcode.js";
import type { TokenResponse } from "../../src/types/index.js";

// Force plain output for predictable string matching
let origPlain: string | undefined;
beforeAll(() => {
  origPlain = process.env["SENTRY_PLAIN_OUTPUT"];
  process.env["SENTRY_PLAIN_OUTPUT"] = "1";
});
afterAll(() => {
  if (origPlain === undefined) {
    delete process.env["SENTRY_PLAIN_OUTPUT"];
  } else {
    process.env["SENTRY_PLAIN_OUTPUT"] = origPlain;
  }
});

describe("buildDeviceFlowDisplay", () => {
  const CODE = "ABCD-EFGH";
  const URL = "https://sentry.io/auth/device/?user_code=ABCD-EFGH";
  const link = {
    userCode: CODE,
    url: URL,
    browserOpened: true,
    isTTY: false,
    purpose: "sign in",
  };

  test("includes complete URL as plain text for copy-paste", () => {
    const lines = buildDeviceFlowDisplay({
      ...link,
      browserOpened: true,
      isTTY: false,
    });
    const joined = lines.join("\n");
    // URL must be literal (no markdown escaping) so it's copyable
    expect(joined).toContain(URL);
  });

  test("preserves underscores in URLs (no markdown escaping)", () => {
    const urlWithUnderscores =
      "https://self_hosted.example.com/auth/device/?user_code=AB_CD";
    const lines = buildDeviceFlowDisplay({
      ...link,
      userCode: "AB_CD",
      url: urlWithUnderscores,
    });
    const joined = lines.join("\n");
    // URL must not be escaped — underscores stay as-is for copy-paste
    expect(joined).toContain(urlWithUnderscores);
    expect(joined).not.toContain("\\_");
  });

  test("includes user code in output", () => {
    const lines = buildDeviceFlowDisplay({
      ...link,
      browserOpened: true,
      isTTY: false,
    });
    const joined = lines.join("\n");
    // Plain mode strips backtick code spans — check for bare code
    expect(joined).toContain(CODE);
  });

  test("omits copy hint when browser opened", () => {
    const lines = buildDeviceFlowDisplay({
      ...link,
      browserOpened: true,
      isTTY: true,
    });
    const joined = lines.join("\n");
    expect(joined).not.toContain("Copy the URL above");
    expect(joined).not.toContain("to copy URL");
  });

  test("shows copy hint when browser did not open (TTY)", () => {
    const lines = buildDeviceFlowDisplay({
      ...link,
      browserOpened: false,
      isTTY: true,
    });
    const joined = lines.join("\n");
    expect(joined).toContain("Copy the URL above to sign in.");
    expect(joined).toContain("to copy URL");
  });

  test("shows copy hint without keyboard shortcut in non-TTY", () => {
    const lines = buildDeviceFlowDisplay({
      ...link,
      browserOpened: false,
      isTTY: false,
    });
    const joined = lines.join("\n");
    expect(joined).toContain("Copy the URL above to sign in.");
    expect(joined).not.toContain("to copy URL");
  });

  test("returns more lines when browser did not open", () => {
    const withBrowser = buildDeviceFlowDisplay({
      ...link,
      browserOpened: true,
      isTTY: false,
    });
    const withoutBrowser = buildDeviceFlowDisplay({
      ...link,
      browserOpened: false,
      isTTY: false,
    });
    // Without browser: extra copy-hint line + blank line
    expect(withoutBrowser.length).toBeGreaterThan(withBrowser.length);
  });
});

describe("showApprovalLink", () => {
  const url = "https://sentry.io/auth/device/?user_code=ABCD-EFGH";
  const previousLevel = logger.level;
  let stderr: string;

  beforeEach(() => {
    stderr = "";
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
  });

  afterEach(() => {
    setLogLevel(previousLevel);
    vi.restoreAllMocks();
  });

  test.each<LogLevelName>(["error", "warn", "info"])(
    "prints the link, code and notes once at log level %s",
    async (level) => {
      setLogLevel(parseLogLevel(level));

      const stopListening = await showApprovalLink({
        url,
        userCode: "ABCD-EFGH",
        purpose: "sign in",
        relayMessage: "Ask the user to open the URL below.",
        notes: ["Only approve if the code matches."],
        waitingMessage: "Waiting...",
        log: logger,
      });
      stopListening();

      for (const shown of [
        `URL:  ${url}`,
        "Code: ABCD-EFGH",
        "Ask the user to open the URL below.",
        "Only approve if the code matches.",
      ]) {
        expect(stderr.split(shown)).toHaveLength(2);
      }
    },
  );
});

describe("runInteractiveLogin", () => {
  let performDeviceFlowSpy: MockInstance<(typeof oauth)["performDeviceFlow"]>;
  let completeOAuthFlowSpy: MockInstance<(typeof oauth)["completeOAuthFlow"]>;
  let openBrowserSpy: MockInstance<(typeof browser)["openBrowser"]>;
  let generateQRCodeSpy: MockInstance<(typeof qrcode)["generateQRCode"]>;
  let setupCopyKeyListenerSpy: MockInstance<
    (typeof clipboard)["setupCopyKeyListener"]
  >;
  let setUserInfoSpy: MockInstance<(typeof dbUser)["setUserInfo"]>;
  let getDbPathSpy: MockInstance<(typeof dbInstance)["getDbPath"]>;

  /** Helper to build a mock TokenResponse with a user whose fields may be null. */
  function makeTokenResponse(user?: {
    id: string;
    name: string | null;
    email: string | null;
  }): TokenResponse {
    return {
      access_token: "sntrys_test_token",
      token_type: "Bearer",
      expires_in: 3600,
      ...(user ? { user } : {}),
    };
  }

  beforeEach(() => {
    completeOAuthFlowSpy = vi
      .spyOn(oauth, "completeOAuthFlow")
      .mockResolvedValue(undefined);
    openBrowserSpy = vi.spyOn(browser, "openBrowser").mockResolvedValue(false);
    generateQRCodeSpy = vi
      .spyOn(qrcode, "generateQRCode")
      .mockResolvedValue("[QR]");
    setupCopyKeyListenerSpy = vi
      .spyOn(clipboard, "setupCopyKeyListener")
      .mockReturnValue(() => {
        // no-op cleanup
      });
    setUserInfoSpy = vi.spyOn(dbUser, "setUserInfo").mockReturnValue(undefined);
    getDbPathSpy = vi.spyOn(dbInstance, "getDbPath").mockReturnValue("/tmp/db");
  });

  afterEach(() => {
    performDeviceFlowSpy.mockRestore();
    completeOAuthFlowSpy.mockRestore();
    openBrowserSpy.mockRestore();
    generateQRCodeSpy.mockRestore();
    setupCopyKeyListenerSpy.mockRestore();
    setUserInfoSpy.mockRestore();
    getDbPathSpy.mockRestore();
  });

  test("null user.name is omitted from result and stored as undefined in setUserInfo", async () => {
    performDeviceFlowSpy = vi
      .spyOn(oauth, "performDeviceFlow")
      .mockImplementation(async (callbacks) => {
        await callbacks.onUserCode(
          "ABCD",
          "https://sentry.io/auth/device/",
          "https://sentry.io/auth/device/?user_code=ABCD",
        );
        return makeTokenResponse({
          id: "48168",
          name: null,
          email: "user@example.com",
        });
      });

    const result = await runInteractiveLogin({ timeout: 1000 });

    expect(result).not.toBeNull();
    expect(result!.user).toBeDefined();
    // name must be absent from the result object (not present as undefined)
    expect("name" in result!.user!).toBe(false);
    expect(result!.user!.email).toBe("user@example.com");
    expect(result!.user!.id).toBe("48168");

    expect(setUserInfoSpy).toHaveBeenCalledWith({
      userId: "48168",
      email: "user@example.com",
      name: undefined,
    });
  });

  test("expectedEmail: refuses a login approved as someone else without storing it", async () => {
    performDeviceFlowSpy = vi
      .spyOn(oauth, "performDeviceFlow")
      .mockResolvedValue(
        makeTokenResponse({
          id: "1",
          name: "Bob",
          email: "bob@example.com",
        }),
      );

    const result = await runInteractiveLogin({
      timeout: 1000,
      newAccount: true,
      expectedEmail: "jane@example.com",
    });

    expect(result).toBeNull();
    expect(completeOAuthFlowSpy).not.toHaveBeenCalled();
    expect(setUserInfoSpy).not.toHaveBeenCalled();
  });

  test("expectedEmail: stores a matching login (case-insensitive) as requested", async () => {
    performDeviceFlowSpy = vi
      .spyOn(oauth, "performDeviceFlow")
      .mockResolvedValue(
        makeTokenResponse({
          id: "1",
          name: "Jane",
          email: "Jane@Example.com",
        }),
      );

    const result = await runInteractiveLogin({
      timeout: 1000,
      newAccount: true,
      expectedEmail: "jane@example.com",
    });

    expect(result).not.toBeNull();
    expect(completeOAuthFlowSpy).toHaveBeenCalledWith(expect.anything(), {
      newAccount: true,
    });
  });

  test("null user.email is omitted from result", async () => {
    performDeviceFlowSpy = vi
      .spyOn(oauth, "performDeviceFlow")
      .mockImplementation(async (callbacks) => {
        await callbacks.onUserCode(
          "EFGH",
          "https://sentry.io/auth/device/",
          "https://sentry.io/auth/device/?user_code=EFGH",
        );
        return makeTokenResponse({
          id: "123",
          name: "Jane Doe",
          email: null,
        });
      });

    const result = await runInteractiveLogin({ timeout: 1000 });

    expect(result).not.toBeNull();
    expect(result!.user!.name).toBe("Jane Doe");
    // email must be absent from the result object
    expect("email" in result!.user!).toBe(false);

    expect(setUserInfoSpy).toHaveBeenCalledWith({
      userId: "123",
      email: undefined,
      name: "Jane Doe",
    });
  });

  test("no user in token response: result.user is undefined, setUserInfo not called", async () => {
    performDeviceFlowSpy = vi
      .spyOn(oauth, "performDeviceFlow")
      .mockImplementation(async (callbacks) => {
        await callbacks.onUserCode(
          "WXYZ",
          "https://sentry.io/auth/device/",
          "https://sentry.io/auth/device/?user_code=WXYZ",
        );
        return makeTokenResponse(); // no user
      });

    const clearUserInfoSpy = vi
      .spyOn(dbUser, "clearUserInfo")
      .mockReturnValue(undefined);

    const result = await runInteractiveLogin({ timeout: 1000 });

    expect(result).not.toBeNull();
    expect(result!.user).toBeUndefined();
    expect(setUserInfoSpy).not.toHaveBeenCalled();
    // Credentials were replaced in place: forget the previous identity.
    expect(clearUserInfoSpy).toHaveBeenCalled();
    clearUserInfoSpy.mockRestore();
  });

  test("no user in token response for a new account: nothing to clear", async () => {
    performDeviceFlowSpy = vi
      .spyOn(oauth, "performDeviceFlow")
      .mockResolvedValue(makeTokenResponse());
    const clearUserInfoSpy = vi
      .spyOn(dbUser, "clearUserInfo")
      .mockReturnValue(undefined);

    await runInteractiveLogin({ timeout: 1000, newAccount: true });

    expect(clearUserInfoSpy).not.toHaveBeenCalled();
    clearUserInfoSpy.mockRestore();
  });

  test("forwards an explicit scope string to performDeviceFlow", async () => {
    performDeviceFlowSpy = vi
      .spyOn(oauth, "performDeviceFlow")
      .mockImplementation(async (callbacks) => {
        await callbacks.onUserCode(
          "SCOP",
          "https://sentry.io/auth/device/",
          "https://sentry.io/auth/device/?user_code=SCOP",
        );
        return makeTokenResponse();
      });

    await runInteractiveLogin({
      timeout: 1000,
      scope: "project:read org:read",
    });

    expect(performDeviceFlowSpy).toHaveBeenCalledWith(
      expect.any(Object),
      1000,
      "project:read org:read",
      undefined,
    );
  });

  test("sends the expected email as the login hint", async () => {
    performDeviceFlowSpy = vi
      .spyOn(oauth, "performDeviceFlow")
      .mockResolvedValue(makeTokenResponse());

    await runInteractiveLogin({
      timeout: 1000,
      expectedEmail: "test@example.com",
    });

    expect(performDeviceFlowSpy).toHaveBeenCalledWith(
      expect.any(Object),
      1000,
      undefined,
      "test@example.com",
    );
  });

  test("forwards undefined scope when none is provided", async () => {
    performDeviceFlowSpy = vi
      .spyOn(oauth, "performDeviceFlow")
      .mockImplementation(async (callbacks) => {
        await callbacks.onUserCode(
          "NONE",
          "https://sentry.io/auth/device/",
          "https://sentry.io/auth/device/?user_code=NONE",
        );
        return makeTokenResponse();
      });

    await runInteractiveLogin({ timeout: 1000 });

    expect(performDeviceFlowSpy).toHaveBeenCalledWith(
      expect.any(Object),
      1000,
      undefined,
      undefined,
    );
  });
});
