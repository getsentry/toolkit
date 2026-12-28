import { afterEach, describe, expect, test, vi } from "vitest";
import { fetchDocPage } from "../sentry-docs/fetcher";

describe("fetchDocPage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("requests <pathname>.md for a URL with a fragment and a query string", async () => {
    const fetchMock = vi.fn(async () => new Response("# page"));
    vi.stubGlobal("fetch", fetchMock);

    await fetchDocPage(
      "https://docs.sentry.io/platforms/javascript/?platform=node#tracing",
    );

    const request = (fetchMock.mock.calls[0] as unknown as [Request])[0];
    expect(request.url).toBe("https://docs.sentry.io/platforms/javascript.md");
  });
});
