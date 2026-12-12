import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CaptureHeader, type CaptureHeaderProps } from "./capture-header.tsx";
import { CaptureStatus } from "./capture-status.tsx";

/** The app shows the capture state in the sidebar, next to this header. */
function Capture(props: CaptureHeaderProps) {
  return (
    <>
      <CaptureHeader {...props} />
      <CaptureStatus {...props} />
    </>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-26T10:00:00.000Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const streamUrl = "http://127.0.0.1:8969/stream/web?cap=SECRET";
const session = {
  id: "web",
  label: "Web app",
  cwd: "/projects/web",
  state: "open" as const,
  streamUrl,
};
const props = {
  streamUrl,
  connection: "connected" as const,
  isClosed: false,
  session,
  onReload: vi.fn(),
  isReloading: false,
};

test("unifies capture identity with receiver connectivity and the last received time", () => {
  render(<Capture {...props} latestEventTime={1793010600000} />);
  expect(screen.getByRole("heading", { name: "Web app" })).not.toBeNull();
  expect(screen.getByText("web", { selector: "[aria-hidden]" })).not.toBeNull();
  expect(screen.getByText("Working directory /projects/web")).not.toBeNull();
  expect(screen.getByText("Capturing")).not.toBeNull();
  expect(screen.getByText("Connected to local receiver")).not.toBeNull();
  expect(screen.getByText(/Last received/)).not.toBeNull();
  expect(document.querySelector("time")?.getAttribute("dateTime")).toBe(
    "2026-10-26T10:30:00.000Z",
  );
  expect(document.body.innerHTML).not.toContain("SECRET");
  const address = screen.getByText("http://127.0.0.1:8969");
  expect(address.getAttribute("title")).toBe("http://127.0.0.1:8969");
  expect(document.body.innerHTML).not.toContain("/stream/web");
  fireEvent.click(screen.getByRole("button", { name: "Reload capture" }));
  expect(props.onReload).toHaveBeenCalledOnce();
});

test("shows a saved capture independently of a failed receiver and preserves the actual deadline", () => {
  render(
    <Capture
      {...props}
      isClosed
      connection="failed"
      expiresAt={1793010600000}
    />,
  );
  expect(screen.getByText("Saved capture")).not.toBeNull();
  expect(screen.getByText("Receiver unavailable")).not.toBeNull();
  expect(screen.getByText(/Saved until/)).not.toBeNull();
  expect(screen.getByRole("button", { name: "Reconnect" })).not.toBeNull();
});

test("does not invent expiry or repeat the picker identity", () => {
  render(
    <Capture
      {...props}
      isClosed
      sessionPicker={<button type="button">Web app picker</button>}
    />,
  );
  expect(screen.getByRole("button", { name: "Web app picker" })).not.toBeNull();
  expect(screen.queryByRole("heading", { name: "Web app" })).toBeNull();
  expect(screen.queryByText(/Saved until/)).toBeNull();
});

test("awaiting a daemon session asks for capture selection without implying capture is active", () => {
  render(
    <Capture
      {...props}
      streamUrl="http://127.0.0.1:8969/stream"
      session={undefined}
      isAwaitingSession
    />,
  );
  expect(screen.getByText("Choose a capture")).not.toBeNull();
  expect(screen.queryByText("Capturing")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reload capture" })).toBeNull();
});

test("never displays stale capture identity or URL credentials after changing receiver", () => {
  render(
    <Capture
      {...props}
      streamUrl="https://receiver.example/stream?token=HIDDEN"
      connection="failed"
    />,
  );
  expect(screen.queryByText("Web app")).toBeNull();
  expect(screen.queryByText("/projects/web")).toBeNull();
  expect(document.body.textContent).not.toMatch(/SECRET|HIDDEN|token=|cap=/);
  expect(screen.getByText("Connection lost")).not.toBeNull();
  expect(screen.getByText("https://receiver.example")).not.toBeNull();
});

test("shows reconnecting state and prevents duplicate reload requests", () => {
  const onReload = vi.fn();
  render(
    <Capture
      {...props}
      connection="reconnecting"
      isReloading
      onReload={onReload}
    />,
  );
  expect(screen.getByText("Connecting")).not.toBeNull();
  const reload = screen.getByRole("button", { name: "Reload capture" });
  expect(reload.hasAttribute("disabled")).toBe(true);
  expect(reload.getAttribute("aria-busy")).toBe("true");
  fireEvent.click(reload);
  expect(onReload).not.toHaveBeenCalled();
});

test("expires at the frozen save deadline despite newer events and preserves capture identity", async () => {
  const onReload = vi.fn();
  const expiresAt = Date.now() + 2000;
  const { rerender } = render(
    <Capture {...props} isClosed expiresAt={expiresAt} onReload={onReload} />,
  );
  expect(screen.getByText("Saved capture")).not.toBeNull();
  expect(vi.getTimerCount()).toBe(2);
  await act(() => vi.advanceTimersByTime(1000));
  rerender(
    <Capture
      {...props}
      isClosed
      expiresAt={expiresAt}
      latestEventTime={Date.now()}
      onReload={onReload}
    />,
  );
  // The header and the status each keep their expiry timer; the third keeps
  // "Last received … ago" fresh.
  expect(vi.getTimerCount()).toBe(3);
  await act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("Saved capture expired")).not.toBeNull();
  expect(screen.getByRole("heading", { name: "Web app" })).not.toBeNull();
  expect(
    screen.getByText(
      "Expired. Events already loaded in this tab remain available.",
    ),
  ).not.toBeNull();
  const reload = screen.getByRole("button", { name: "Reload capture" });
  expect(reload.hasAttribute("disabled")).toBe(true);
  fireEvent.click(reload);
  expect(onReload).not.toHaveBeenCalled();
  // Only the "ago" clock is left once the capture expires.
  expect(vi.getTimerCount()).toBe(1);
});

test("never infers or carries forward expiry for an older receiver omitting metadata", async () => {
  const { rerender } = render(
    <Capture {...props} isClosed expiresAt={Date.now() - 1} />,
  );
  expect(screen.getByText("Saved capture expired")).not.toBeNull();
  rerender(
    <Capture
      {...props}
      streamUrl="http://127.0.0.1:8970/stream"
      session={undefined}
      isClosed
    />,
  );
  expect(screen.getByText("Saved capture")).not.toBeNull();
  expect(screen.queryByText(/Saved until/)).toBeNull();
  expect(
    screen
      .getByRole("button", { name: "Reload capture" })
      .hasAttribute("disabled"),
  ).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  await act(() => vi.advanceTimersByTime(24 * 60 * 60 * 1000));
  expect(screen.getByText("Saved capture")).not.toBeNull();
});

test("caps expiry timer delays and cleans up the single pending timer on unmount", async () => {
  const maxTimeout = 2_147_483_647;
  const expiresAt = Date.now() + maxTimeout + 1000;
  const { rerender, unmount } = render(
    <Capture {...props} isClosed expiresAt={expiresAt} />,
  );
  expect(vi.getTimerCount()).toBe(2);
  await act(() => vi.advanceTimersByTime(maxTimeout));
  expect(screen.getByText("Saved capture")).not.toBeNull();
  expect(vi.getTimerCount()).toBe(2);
  await act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText("Saved capture expired")).not.toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  rerender(<Capture {...props} isClosed expiresAt={Date.now() + 1000} />);
  expect(vi.getTimerCount()).toBe(2);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

test("keeps the name, details and single reload action in one slim row", () => {
  render(<Capture {...props} latestEventTime={1793010600000} />);
  const header = screen.getByRole("banner", { name: "Capture context" });
  const row = header.firstElementChild;
  const reload = screen.getByRole("button", { name: "Reload capture" });
  expect(row?.contains(reload)).toBe(true);
  expect(row?.textContent).toContain("Last received");
  // A live capture says so in its badge; the connection text is for screen readers.
  expect(screen.getByText("Connected to local receiver").className).toContain(
    "sr-only",
  );
  expect(
    screen.getAllByRole("button", { name: "Reload capture" }),
  ).toHaveLength(1);
});
