import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { LOCAL_SESSIONS_EVENT } from "../../../../packages/cli/src/commands/local/viewer-protocol.ts";
import { SessionSwitcher } from "./session-switcher.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const directoryUrl = "http://127.0.0.1:8969/stream";

/** The daemon's /stream sends the session list as an SSE event. */
function stubSessions(sessions: unknown[]) {
  vi.stubGlobal(
    "EventSource",
    class extends EventTarget {
      constructor() {
        super();
        queueMicrotask(() =>
          this.dispatchEvent(
            new MessageEvent(LOCAL_SESSIONS_EVENT, {
              data: JSON.stringify({ sessions }),
            }),
          ),
        );
      }
      close() {}
    },
  );
}
const active = {
  id: "web",
  label: "Web app",
  cwd: "/projects/web",
  state: "open",
  streamUrl: "http://127.0.0.1:8969/stream/web?cap=web",
};
const saved = {
  id: "old",
  label: "Previous run",
  cwd: "/projects/web",
  state: "retained",
  streamUrl: "http://127.0.0.1:8969/stream/old?cap=old",
};

test("reports the current capture metadata and clears it for an unknown stream", async () => {
  stubSessions([active, saved]);
  const onCurrentSessionChange = vi.fn();
  const props = {
    directoryUrl,
    streamUrl: active.streamUrl,
    onSelect: vi.fn(),
    onCurrentSessionChange,
  };
  const { rerender } = render(<SessionSwitcher {...props} />);
  await waitFor(() =>
    expect(onCurrentSessionChange).toHaveBeenLastCalledWith(active),
  );
  expect(screen.getByText("Capturing")).not.toBeNull();
  rerender(
    <SessionSwitcher {...props} streamUrl="http://127.0.0.1:8969/stream" />,
  );
  await waitFor(() =>
    expect(onCurrentSessionChange).toHaveBeenLastCalledWith(undefined),
  );
});

test("hides duplicate header state while retaining capturing and saved choices", async () => {
  stubSessions([active, saved]);
  const onSelect = vi.fn();
  render(
    <SessionSwitcher
      directoryUrl={directoryUrl}
      streamUrl={active.streamUrl}
      onSelect={onSelect}
      showState={false}
    />,
  );
  await screen.findByText("Web app");
  expect(screen.queryByText("Capturing")).toBeNull();
  fireEvent.click(screen.getByRole("combobox", { name: "Session" }));
  const option = await screen.findByRole("option", {
    name: /Previous run · Saved/,
  });
  expect(
    screen.getByRole("option", { name: /Web app · Capturing/ }),
  ).not.toBeNull();
  fireEvent.click(option);
  expect(onSelect).toHaveBeenCalledWith(saved.streamUrl);
});

test("shows the end of each path and keeps the full path in the title and name", async () => {
  const cwd = "/home/me/src/acme-worker/packages/cli";
  stubSessions([{ ...active, cwd }]);
  render(
    <SessionSwitcher
      directoryUrl={directoryUrl}
      streamUrl={active.streamUrl}
      onSelect={vi.fn()}
    />,
  );
  await screen.findByText("Web app");
  fireEvent.click(screen.getByRole("combobox", { name: "Session" }));
  const option = await screen.findByRole("option", {
    name: new RegExp(`Web app · Capturing · ${cwd}`),
  });
  expect(option.textContent).toContain("\u2026/acme-worker/packages/cli");
  expect(option.textContent).not.toContain(cwd);
  expect(option.getAttribute("title")).toBe(`${cwd}\nSession web`);
});
