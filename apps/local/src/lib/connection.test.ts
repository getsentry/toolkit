import { afterEach, expect, test } from "vitest";
import {
  hasStartupConnectionLink,
  readRecentReceivers,
  RECENT_RECEIVERS_STORAGE_KEY,
  rememberReceiver,
  saveRecentReceivers,
} from "./connection.ts";

afterEach(() => {
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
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
      "?url=" + encodeURIComponent("http://localhost:8969/stream/web?cap=read"),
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
      encodeURIComponent("http://127.0.0.1:8969/stream/web?cap=read"),
  );
  expect(hasStartupConnectionLink()).toBe(true);
});

test("recent receivers keep the newest five, without duplicates", () => {
  let recent: string[] = [];
  for (const host of ["a", "b", "c", "d", "e", "f"])
    recent = rememberReceiver(recent, `https://${host}.dev.example/stream`);
  recent = rememberReceiver(recent, "https://d.dev.example/stream");
  expect(recent).toEqual([
    "https://d.dev.example/stream",
    "https://f.dev.example/stream",
    "https://e.dev.example/stream",
    "https://c.dev.example/stream",
    "https://b.dev.example/stream",
  ]);
});

test("a daemon session is remembered as its daemon's /stream", () => {
  expect(rememberReceiver([], "http://localhost:8969/stream/web-123")).toEqual([
    "http://localhost:8969/stream",
  ]);
});

test.each([
  "not a url",
  "http://remote.example/stream",
  "https://remote.example/stream?token=secret",
])("recent receivers skip %s", (stream) => {
  expect(rememberReceiver([], stream)).toEqual([]);
});

test("recent receivers survive a reload and drop bad stored entries", () => {
  saveRecentReceivers(["https://app.dev.example/stream"]);
  expect(readRecentReceivers()).toEqual(["https://app.dev.example/stream"]);
  window.localStorage.setItem(
    RECENT_RECEIVERS_STORAGE_KEY,
    JSON.stringify([
      "https://app.dev.example/stream",
      42,
      "javascript:alert(1)",
      "http://localhost:8969/stream",
    ]),
  );
  expect(readRecentReceivers()).toEqual([
    "https://app.dev.example/stream",
    "http://localhost:8969/stream",
  ]);
  window.localStorage.setItem(RECENT_RECEIVERS_STORAGE_KEY, "{");
  expect(readRecentReceivers()).toEqual([]);
});
