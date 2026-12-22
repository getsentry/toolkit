/** `--web` on `@local/<session>` opens the viewer, never a page on Sentry. */

import { afterEach, describe, expect, test, vi } from "vitest";
import { getProject } from "../../src/lib/api-client.js";
import { openInBrowser } from "../../src/lib/browser.js";
import {
  resetLocalServerForTesting,
  setLocalServerLocator,
} from "../../src/lib/local-server.js";
import { openLocalViewer } from "../../src/lib/local-viewer.js";

vi.mock("../../src/lib/api-client.js", () => ({ getProject: vi.fn() }));
vi.mock("../../src/lib/browser.js", () => ({ openInBrowser: vi.fn() }));

afterEach(() => {
  resetLocalServerForTesting();
  vi.clearAllMocks();
});

describe("openLocalViewer", () => {
  test("opens the viewer on the session's ID", async () => {
    setLocalServerLocator(async () => "http://localhost:8969");
    vi.mocked(getProject).mockResolvedValue({
      id: "0190a6e1-0000-7000-8000-00000000000a",
    } as Awaited<ReturnType<typeof getProject>>);

    expect(await openLocalViewer("@local", "web")).toBe(true);

    const [opened] = vi.mocked(openInBrowser).mock.calls[0] ?? [];
    const url = new URL(opened ?? "");
    expect(url.hostname).toMatch(/^(local\.sentry\.dev|localhost)$/);
    expect(url.searchParams.get("url")).toBe("http://localhost:8969/stream");
    expect(url.searchParams.get("session")).toBe(
      "0190a6e1-0000-7000-8000-00000000000a",
    );
  });

  test("fails without a session and leaves other organizations alone", async () => {
    await expect(openLocalViewer("@local", undefined)).rejects.toThrow(
      "@local/<session>/",
    );
    expect(await openLocalViewer("local", "web")).toBe(false);
    expect(openInBrowser).not.toHaveBeenCalled();
  });
});
