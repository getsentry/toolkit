import type { ErrorEvent } from "@sentry/react";
import { describe, expect, test } from "vitest";
import { scrubBreadcrumb, scrubEvent } from "./sentry-scrub.ts";

const RECEIVER_PAGE =
  "https://local.sentry.dev/traces?url=http%3A%2F%2Flocalhost%3A8969%2Fstream%2Fabc#event-1";

describe("scrubBreadcrumb", () => {
  test.each(["console", "fetch", "xhr", "ui.click", "ui.input"])(
    "drops %s breadcrumbs",
    (category) => {
      expect(
        scrubBreadcrumb({ category, message: "captured data" }),
      ).toBeNull();
    },
  );

  test("keeps route changes without the receiver URL", () => {
    expect(
      scrubBreadcrumb({
        category: "navigation",
        data: {
          from: RECEIVER_PAGE,
          to: "/errors?url=http://localhost:8969/stream#event-1",
        },
      }),
    ).toEqual({
      category: "navigation",
      data: { from: "https://local.sentry.dev/traces", to: "/errors" },
    });
  });
});

describe("scrubEvent", () => {
  test("removes the receiver URL from the request", () => {
    const event: ErrorEvent = {
      type: undefined,
      request: {
        url: RECEIVER_PAGE,
        query_string: "url=http://localhost:8969/stream",
        headers: { Referer: RECEIVER_PAGE, "User-Agent": "test" },
      },
    };
    expect(scrubEvent(event).request).toEqual({
      url: "https://local.sentry.dev/traces",
      headers: { "User-Agent": "test" },
    });
  });
});
