import { describe, expect, test, vi } from "vitest";
import {
  assertLoopbackHostForUi,
  buildLocalUiUrl,
  formatLocalServerUrl,
  getLocalUiBaseUrl,
  getLocalUiConnectionUrl,
  openLocalUi,
} from "../../../src/commands/local/ui.js";
import { logger } from "../../../src/lib/logger.js";
import { openBrowser } from "../../../src/lib/browser.js";

vi.mock("../../../src/lib/browser.js", () => ({
  openBrowser: vi.fn(),
}));

describe("local UI URLs", () => {
  test("builds a hosted connection link with the actual receiver port and the session ID", () => {
    const url = new URL(
      getLocalUiConnectionUrl(
        "http://127.0.0.1:9012/_local/v1/sessions/web/stream",
      )!,
    );
    expect(url.origin).toBe("https://local.sentry.dev");
    expect(url.searchParams.get("url")).toBe("http://127.0.0.1:9012/stream");
    expect(url.searchParams.get("session")).toBe("web");
    const plain = new URL(getLocalUiConnectionUrl("http://[::1]:9012")!);
    expect(plain.searchParams.get("url")).toBe("http://[::1]:9012/stream");
    expect(plain.searchParams.has("session")).toBe(false);
    expect(getLocalUiConnectionUrl("http://0.0.0.0:9012")).toBeUndefined();
  });

  test("--open uses the same url and session link as the printed hint", () => {
    const url = new URL(
      buildLocalUiUrl("http://localhost:8969/_local/v1/sessions/web/stream"),
    );
    expect(url.hash).toBe("");
    expect(url.searchParams.get("url")).toBe("http://localhost:8969/stream");
    expect(url.searchParams.get("session")).toBe("web");
  });

  test("prints the viewer link when a browser launch fails", async () => {
    vi.mocked(openBrowser).mockResolvedValueOnce(false);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      await openLocalUi("http://localhost:8969/_local/v1/sessions/web/stream");
      const warned = warn.mock.calls.map((call) => String(call[0])).join("\n");
      expect(warned).toContain("Could not open browser. Visit http");
      expect(warned).toContain("session=web");
    } finally {
      warn.mockRestore();
    }
  });

  test("uses the Vite UI in development", () => {
    expect(getLocalUiBaseUrl("development")).toBe("http://localhost:5173");
  });

  test("uses the hosted UI outside development", () => {
    expect(getLocalUiBaseUrl("production")).toBe("https://local.sentry.dev");
    expect(getLocalUiBaseUrl("nightly")).toBe("https://local.sentry.dev");
  });

  test("formats IPv6 loopback URLs correctly", () => {
    expect(formatLocalServerUrl("::1", 8969)).toBe("http://[::1]:8969");
    expect(buildLocalUiUrl("http://[::1]:8969")).toBe(
      "http://localhost:5173/?url=http%3A%2F%2F%5B%3A%3A1%5D%3A8969%2Fstream",
    );
  });

  test("refuses to send the browser to a non-loopback receiver", () => {
    expect(() => buildLocalUiUrl("http://example.com:8969")).toThrow(
      "--open requires a loopback --host",
    );
  });

  test("validates an --open host before a receiver is started", () => {
    expect(() => assertLoopbackHostForUi("0.0.0.0")).toThrow(
      "--open requires a loopback --host",
    );
  });

  test("does not fail capture when the browser cannot be opened", async () => {
    const openBrowserMock = vi.mocked(openBrowser);
    openBrowserMock.mockResolvedValueOnce(false);

    await expect(openLocalUi("http://localhost:8969")).resolves.toBeUndefined();
  });

  test("does not fail capture when browser launch rejects unexpectedly", async () => {
    const openBrowserMock = vi.mocked(openBrowser);
    openBrowserMock.mockRejectedValueOnce(new Error("browser unavailable"));

    await expect(openLocalUi("http://localhost:8969")).resolves.toBeUndefined();
  });
});
