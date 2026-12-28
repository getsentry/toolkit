import { afterEach, expect, test, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { defaultEventFilters } from "@/lib/event-filters.ts";
import { EventFilterControls } from "./event-filter-controls.tsx";

afterEach(cleanup);

test("sort menu shows the current order and changes it", () => {
  const onChange = vi.fn();
  render(
    <EventFilterControls
      items={[]}
      filters={defaultEventFilters}
      onChange={onChange}
      showLogger={false}
    />,
  );

  const sort = screen.getByRole("button", { name: "Sort: Received order" });
  fireEvent.keyDown(sort, { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: "Newest first" }));

  expect(onChange).toHaveBeenCalledWith({
    ...defaultEventFilters,
    sort: "newest",
  });
});

function stubPhone() {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media.includes("max-width"),
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

async function expectSheet(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
  const sheet = await screen.findByRole("dialog", { name });
  expect(sheet.getAttribute("data-slot")).toBe("drawer-content");
  fireEvent.keyDown(sheet, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name })).toBeNull(),
  );
}

test("on phones, sort, filters, and columns open as bottom sheets", async () => {
  stubPhone();
  try {
    const onChange = vi.fn();
    render(
      <EventFilterControls
        items={[]}
        filters={defaultEventFilters}
        onChange={onChange}
        showLogger={false}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Sort: Received order" }),
    );
    const sort = await screen.findByRole("dialog", { name: "Sort" });
    expect(sort.getAttribute("data-slot")).toBe("drawer-content");
    expect(
      screen
        .getByRole("button", { name: "Received order" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Newest first" }));
    expect(onChange).toHaveBeenCalledWith({
      ...defaultEventFilters,
      sort: "newest",
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Sort" })).toBeNull(),
    );

    await expectSheet("Filters");
    await expectSheet("Columns");
  } finally {
    vi.unstubAllGlobals();
  }
});
