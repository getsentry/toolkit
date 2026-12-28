import { afterEach, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OpenInEditor } from "./open-in-editor.tsx";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function openMenu() {
  fireEvent.keyDown(screen.getByRole("button", { name: "Choose editor" }), {
    key: "Enter",
  });
}

test("opens files in Grok Build until another editor is picked, then remembers it", () => {
  render(<OpenInEditor path="/app/checkout.ts" line={42} column={7} />);
  expect(
    screen
      .getByRole("link", { name: "Open in Grok Build" })
      .getAttribute("href"),
  ).toBe("cursor://file/app/checkout.ts:42:7");

  openMenu();
  const zed = screen.getByRole("menuitem", { name: "Zed" });
  expect(zed.getAttribute("href")).toBe("zed://file/app/checkout.ts:42:7");
  fireEvent.click(zed);

  expect(
    screen.getByRole("link", { name: "Open in Zed" }).getAttribute("href"),
  ).toBe("zed://file/app/checkout.ts:42:7");
  expect(window.localStorage.getItem("editor")).toBe('"zed"');

  cleanup();
  render(<OpenInEditor path="/app/checkout.ts" line={42} />);
  expect(
    screen.getByRole("link", { name: "Open in Zed" }).getAttribute("href"),
  ).toBe("zed://file/app/checkout.ts:42");
});

test("falls back to Grok Build when storage holds an unknown editor", () => {
  window.localStorage.setItem("editor", '"notepad"');
  render(<OpenInEditor path="/app/checkout.ts" />);
  expect(
    screen
      .getByRole("link", { name: "Open in Grok Build" })
      .getAttribute("href"),
  ).toBe("cursor://file/app/checkout.ts");
});

test("shows nothing for paths an editor cannot open", () => {
  render(<OpenInEditor path="app:///checkout.js" line={3} />);
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("button", { name: "Choose editor" })).toBeNull();
});
