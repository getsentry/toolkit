import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { DetailDrawerContext } from "@/lib/detail-drawer.ts";
import { ResizableWorkspace } from "./resizable-workspace.tsx";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderWorkspace(storageKey = "test.width") {
  return render(
    <ResizableWorkspace
      list={<p>Events</p>}
      listLabel="Event list"
      storageKey={storageKey}
    >
      <p>Inspector</p>
    </ResizableWorkspace>,
  );
}

/** jsdom has no layout, so place the panes as a 1200px desktop browser would. */
function layOutDesktop(storageKey: string) {
  const boxes: Record<string, [left: number, width: number]> = {
    [storageKey]: [0, 1200],
    list: [0, 480],
    separator: [480, 1],
    inspector: [481, 719],
  };
  const boxOf = (element: HTMLElement) =>
    boxes[
      element.getAttribute("role") === "separator" ? "separator" : element.id
    ] ?? [0, 0];
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
    function (this: HTMLElement) {
      return boxOf(this)[0];
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return boxOf(this)[1];
    },
  );
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const [left, width] = boxOf(this);
      return new DOMRect(left, 0, width, 800);
    },
  );
}

test("wide workspaces show the list, a labeled separator, and the inspector", () => {
  renderWorkspace();
  expect(
    screen.getByRole("complementary", { name: "Event list" }),
  ).toBeDefined();
  expect(
    screen.getByRole("separator", { name: "Resize Event list" }),
  ).toBeDefined();
  expect(screen.getByText("Inspector")).toBeDefined();
});

test("narrow windows stack the list above the inspector", () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  renderWorkspace();
  expect(
    screen.getByRole("complementary", { name: "Event list" }).className,
  ).toContain("h-44");
  expect(screen.queryByRole("separator")).toBeNull();
  expect(screen.getByText("Inspector")).toBeDefined();
});

test("keyboard resizing saves the layout for the next visit", () => {
  layOutDesktop("keyboard.width");
  const { unmount } = renderWorkspace("keyboard.width");
  const separator = screen.getByRole("separator", {
    name: "Resize Event list",
  });
  // The list starts at 40% of the workspace.
  expect(separator.getAttribute("aria-valuenow")).toBe("40");
  fireEvent.keyDown(separator, { key: "ArrowRight" });
  const resized = Number(separator.getAttribute("aria-valuenow"));
  expect(resized).toBeGreaterThan(40);
  const saved = localStorage.getItem("react-resizable-panels:keyboard.width");
  expect(JSON.parse(saved ?? "{}")).toMatchObject({ list: resized });
  unmount();
  renderWorkspace("keyboard.width");
  expect(
    screen
      .getByRole("separator", { name: "Resize Event list" })
      .getAttribute("aria-valuenow"),
  ).toBe(String(resized));
});

test("unavailable storage leaves a usable workspace", () => {
  layOutDesktop("blocked.width");
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  renderWorkspace("blocked.width");
  const separator = screen.getByRole("separator", {
    name: "Resize Event list",
  });
  fireEvent.keyDown(separator, { key: "ArrowRight" });
  expect(Number(separator.getAttribute("aria-valuenow"))).toBeGreaterThan(40);
  expect(screen.getByText("Inspector")).toBeDefined();
});

test("phones show the list and open details in a bottom drawer", async () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("max-width"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  render(
    <ResizableWorkspace
      list={
        <button type="button" data-opens-detail>
          Checkout failed
        </button>
      }
      listLabel="Event list"
      storageKey="test.width"
    >
      <p>Inspector</p>
    </ResizableWorkspace>,
  );
  expect(screen.queryByText("Inspector")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Checkout failed" }));
  const drawer = await screen.findByRole("dialog", { name: "Details" });
  expect(drawer.textContent).toContain("Inspector");
  // Focus moves into the drawer, not left on the row behind the overlay.
  await waitFor(() =>
    expect(drawer.contains(document.activeElement)).toBe(true),
  );
});

test("a pick made outside the list, such as from search, opens the phone drawer", async () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("max-width"),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  const setOpen = vi.fn();
  const { rerender } = render(
    <DetailDrawerContext.Provider value={{ open: false, setOpen }}>
      <ResizableWorkspace
        list={<p>Events</p>}
        listLabel="Event list"
        storageKey="test.width"
      >
        <p>Inspector</p>
      </ResizableWorkspace>
    </DetailDrawerContext.Provider>,
  );
  expect(screen.queryByText("Inspector")).toBeNull();
  rerender(
    <DetailDrawerContext.Provider value={{ open: true, setOpen }}>
      <ResizableWorkspace
        list={<p>Events</p>}
        listLabel="Event list"
        storageKey="test.width"
      >
        <p>Inspector</p>
      </ResizableWorkspace>
    </DetailDrawerContext.Provider>,
  );
  const drawer = await screen.findByRole("dialog", { name: "Details" });
  expect(drawer.textContent).toContain("Inspector");
});

test("leaving the phone layout closes the detail drawer", () => {
  let phone = true;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    get matches() {
      return media.includes("max-width") ? phone : !phone;
    },
    addEventListener: (_: string, listener: () => void) =>
      listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) =>
      listeners.delete(listener),
  }));
  const setOpen = vi.fn();
  render(
    <DetailDrawerContext.Provider value={{ open: true, setOpen }}>
      <ResizableWorkspace
        list={<p>Events</p>}
        listLabel="Event list"
        storageKey="test.width"
      >
        <p>Inspector</p>
      </ResizableWorkspace>
    </DetailDrawerContext.Provider>,
  );
  expect(setOpen).not.toHaveBeenCalledWith(false);
  phone = false;
  act(() => {
    for (const listener of listeners) listener();
  });
  expect(setOpen).toHaveBeenCalledWith(false);
});
