import { afterEach, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
