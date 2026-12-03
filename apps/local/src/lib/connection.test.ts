import { afterEach, expect, test } from "vitest";
import { hasStartupConnectionLink } from "./connection.ts";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

test("only a receiver link in the page URL connects on load", () => {
  window.history.replaceState(null, "", "/");
  expect(hasStartupConnectionLink()).toBe(false);
  window.history.replaceState(
    null,
    "",
    "/?url=" + encodeURIComponent("http://127.0.0.1:8969/stream"),
  );
  expect(hasStartupConnectionLink()).toBe(true);
});

test.each([
  {
    search: "?url=" + encodeURIComponent("https://remote.example/stream"),
    hash: "",
  },
  {
    search:
      "?url=" +
      encodeURIComponent(
        "http://localhost:8969/_local/v1/sessions/web/stream?cap=read",
      ),
    hash: "",
  },
  {
    search: "",
    hash: "#stream=" + encodeURIComponent("https://remote.example/stream"),
  },
])(
  "ignored connection links do not connect on load: $search $hash",
  ({ search, hash }) => {
    window.history.replaceState(null, "", "/" + search + hash);
    expect(hasStartupConnectionLink()).toBe(false);
  },
);

test("startup applies a valid query when an invalid fragment is ignored", () => {
  window.history.replaceState(
    null,
    "",
    "/?url=" +
      encodeURIComponent("http://127.0.0.1:8969/stream") +
      "#stream=invalid",
  );
  expect(hasStartupConnectionLink()).toBe(true);
});

test("a scoped CLI fragment connects on load", () => {
  window.history.replaceState(
    null,
    "",
    "/#stream=" +
      encodeURIComponent(
        "http://127.0.0.1:8969/_local/v1/sessions/web/stream?cap=read",
      ),
  );
  expect(hasStartupConnectionLink()).toBe(true);
});
