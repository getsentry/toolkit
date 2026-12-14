import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { createLocalTelemetryStore } from "../lib/telemetry-store.ts";
import { workspacePath } from "../lib/workspace.ts";
import {
  WorkspaceSidebar,
  type WorkspaceSidebarProps,
} from "./workspace-sidebar.tsx";

afterEach(cleanup);
function sidebarProps(): WorkspaceSidebarProps {
  return {
    activeView: "live",
    canSearch: true,
    collapsed: false,
    snapshot: createLocalTelemetryStore().getSnapshot(),
    traceCount: 0,
    onChangeReceiver: vi.fn(),
    onOpenSettings: vi.fn(),
    onOpenCommand: vi.fn(),
    onSelect: vi.fn(),
    onToggle: vi.fn(),
  };
}

test("keeps core views prominent and reveals diagnostics without changing compatible routes", () => {
  const props = sidebarProps();
  render(<WorkspaceSidebar {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Open events view" }));
  expect(props.onSelect).toHaveBeenCalledWith("live");
  expect(workspacePath("live")).toBe("/live");
  expect(screen.queryByRole("button", { name: "Open sdks view" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Diagnostics" }));
  fireEvent.click(screen.getByRole("button", { name: "Open sdks view" }));
  expect(props.onSelect).toHaveBeenCalledWith("sdks");
  expect(workspacePath("sdks")).toBe("/sdks");
});

test("opens diagnostics for the selected route and lets users collapse it", () => {
  render(<WorkspaceSidebar {...sidebarProps()} activeView="envelopes" />);
  expect(
    screen
      .getByRole("button", { name: "Open envelopes view" })
      .getAttribute("aria-current"),
  ).toBe("page");
  const diagnostics = screen.getByRole("button", { name: "Diagnostics" });
  expect(diagnostics.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(diagnostics);
  expect(
    screen.queryByRole("button", { name: "Open envelopes view" }),
  ).toBeNull();
});

test("labels session-wide search and hands its persistent trigger to the command dialog", () => {
  const props = sidebarProps();
  render(<WorkspaceSidebar {...props} />);
  const search = screen.getByRole("button", { name: "Search this session" });
  expect(search.textContent).toContain("Search this session");
  fireEvent.click(search);
  expect(props.onOpenCommand).toHaveBeenCalledWith(search);
  expect(screen.queryByRole("status")).toBeNull();
});

test("opens Switch receiver and Settings from the sidebar footer", () => {
  const props = sidebarProps();
  render(<WorkspaceSidebar {...props} />);
  const switchReceiver = screen.getByRole("button", {
    name: "Switch receiver",
  });
  fireEvent.click(switchReceiver);
  expect(props.onChangeReceiver).toHaveBeenCalledWith(switchReceiver);
  const settings = screen.getByRole("button", { name: "Settings" });
  fireEvent.click(settings);
  expect(props.onOpenSettings).toHaveBeenCalledWith(settings);
  // Capture actions live in the capture header, not the sidebar.
  expect(screen.queryByRole("button", { name: "Clear view" })).toBeNull();
});

test("keeps search and footer actions keyboard named when the sidebar is collapsed", () => {
  const props = sidebarProps();
  render(<WorkspaceSidebar {...props} collapsed />);
  for (const name of ["Search this session", "Switch receiver", "Settings"]) {
    expect(screen.getByRole("button", { name })).not.toBeNull();
  }
  fireEvent.click(screen.getByRole("button", { name: "Expand sidebar" }));
  expect(props.onToggle).toHaveBeenCalledOnce();
});
