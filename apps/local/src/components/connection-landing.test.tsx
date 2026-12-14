import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ConnectionLanding } from "./connection-landing.tsx";
import { ReceiverDialog } from "./receiver-dialog.tsx";
import * as loopback from "@/lib/loopback-permission.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const form = {
  endpoint: "http://localhost:8969/stream",
  isConnecting: false,
  onConnect: vi.fn(),
  onEndpointChange: vi.fn(),
  recentReceivers: [],
  onSelectRecent: vi.fn(),
  onForgetRecent: vi.fn(),
};
test("first run copies a capture command and can connect to a running receiver", () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  render(<ConnectionLanding {...form} phase="editing" />);
  expect(
    screen.getByRole("heading", { name: "Capture a local session" }),
  ).not.toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Copy npx local run command" }),
  );
  expect(writeText).toHaveBeenCalledWith(
    "npx sentry@latest local run --session web --open",
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Copy local run command" }),
  );
  expect(writeText).toHaveBeenCalledWith(
    "sentry local run --session web --open",
  );
  expect(
    screen.getByRole("link", { name: "Sentry CLI" }).getAttribute("href"),
  ).toBe("https://cli.sentry.dev/");
  expect(
    screen.getByRole("heading", { name: "Connect to a running app" }),
  ).not.toBeNull();
  fireEvent.submit(
    screen.getByRole("button", { name: "Connect" }).closest("form")!,
  );
  expect(form.onConnect).toHaveBeenCalledOnce();
});

test("switching receivers preserves the current feed and does not show onboarding", () => {
  render(
    <ReceiverDialog
      {...form}
      open
      onOpenChange={vi.fn()}
      triggerRef={{ current: null }}
    />,
  );
  expect(
    screen.getByRole("dialog", { name: "Switch receiver" }),
  ).not.toBeNull();
  expect(screen.getByText(/current feed stays open/)).not.toBeNull();
  expect(
    screen.queryByRole("button", { name: /local run command/ }),
  ).toBeNull();
});

test.each([
  ["prompt", "Allow access to localhost", "Allow access"],
  ["denied", "Your browser is blocking localhost", "Reload page"],
] as const)(
  "the hosted viewer asks for local network access when it is %s",
  (permission, title, action) => {
    vi.spyOn(loopback, "useLoopbackPermission").mockReturnValue(permission);
    const request = vi
      .spyOn(loopback, "requestLoopbackAccess")
      .mockImplementation(() => {});
    render(<ConnectionLanding {...form} phase="editing" />);
    expect(screen.getByRole("heading", { name: title })).not.toBeNull();
    const button = screen.getByRole("button", { name: action });
    if (permission === "prompt") {
      fireEvent.click(button);
      expect(request).toHaveBeenCalledWith(form.endpoint);
    }
  },
);

test("no permission card once access is allowed", () => {
  vi.spyOn(loopback, "useLoopbackPermission").mockReturnValue("granted");
  render(<ConnectionLanding {...form} phase="editing" />);
  expect(screen.queryByText(/local network access/)).toBeNull();
});

test("recent receivers connect or forget with one click", () => {
  const onSelectRecent = vi.fn();
  const onForgetRecent = vi.fn();
  const remote = "https://app.dev.example/stream";
  render(
    <ConnectionLanding
      {...form}
      recentReceivers={[remote, "http://localhost:8969/stream"]}
      onSelectRecent={onSelectRecent}
      onForgetRecent={onForgetRecent}
      phase="editing"
    />,
  );
  expect(
    screen.getByRole("region", { name: "Recent receivers" }),
  ).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: `Connect to ${remote}` }));
  expect(onSelectRecent).toHaveBeenCalledWith(remote);
  fireEvent.click(screen.getByRole("button", { name: `Forget ${remote}` }));
  expect(onForgetRecent).toHaveBeenCalledWith(remote);
});

test("no recent receivers section until one is saved", () => {
  render(<ConnectionLanding {...form} phase="editing" />);
  expect(screen.queryByRole("region", { name: "Recent receivers" })).toBeNull();
});

test("Switch receiver lists recent receivers next to the form", () => {
  const onSelectRecent = vi.fn();
  render(
    <ReceiverDialog
      {...form}
      recentReceivers={["https://app.dev.example/stream"]}
      onSelectRecent={onSelectRecent}
      open
      onOpenChange={vi.fn()}
      triggerRef={{ current: null }}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", {
      name: "Connect to https://app.dev.example/stream",
    }),
  );
  expect(onSelectRecent).toHaveBeenCalledWith("https://app.dev.example/stream");
});
