import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useRef, useState } from "react";
import { CaptureActionBar, ReceiverControls } from "./receiver-controls.tsx";
import { LocalSettings } from "./local-settings.tsx";
import { ThemeProvider } from "./theme-provider.tsx";

// The bottom sheet (vaul) reads matchMedia, which jsdom lacks.
function stubMatchMedia() {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}
beforeEach(stubMatchMedia);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const connection = {
  label: "Connected to local receiver",
  tone: "success",
} as const;

test("mobile receiver actions open in a bottom sheet that dismisses with Escape and restores focus", async () => {
  render(
    <ReceiverControls
      connection={connection}
      retainedItemCount={2}
      onClear={vi.fn()}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Capture actions" });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", {
    name: "Capture actions",
  });
  // It opens as a bottom sheet, like the phone detail drawer.
  expect(dialog.getAttribute("data-slot")).toBe("drawer-content");
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("mobile Settings opens the shared modal without the closing sheet stealing focus", async () => {
  function ViewerActions() {
    const [open, setOpen] = useState(false);
    const ref = useRef<HTMLButtonElement | null>(null);
    return (
      <ThemeProvider attribute="class" defaultTheme="light">
        <ReceiverControls
          connection={connection}
          retainedItemCount={2}
          onClear={vi.fn()}
          onOpenSettings={(trigger) => {
            ref.current = trigger;
            setOpen(true);
          }}
        />
        <LocalSettings
          triggerRef={ref}
          open={open}
          onOpenChange={setOpen}
          supported={false}
          editable={false}
          limit={500}
          count={2}
          streamUrl="http://127.0.0.1:8969/stream"
        />
      </ThemeProvider>
    );
  }
  render(<ViewerActions />);
  const trigger = screen.getByRole("button", { name: "Capture actions" });
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
  await screen.findByRole("dialog", { name: "Settings" });
  expect(screen.queryByRole("dialog", { name: "Capture actions" })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Light" }),
    ),
  );
  expect(screen.queryByRole("button", { name: /Use .* mode/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(trigger));
});

test("mobile actions prevent empty clears and duplicate close requests", async () => {
  const clear = vi.fn();
  const close = vi.fn();
  const add = vi.fn();
  render(
    <ReceiverControls
      connection={connection}
      retainedItemCount={0}
      onClear={clear}
      onCloseSession={close}
      isClosingSession
      onAddReceiver={add}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Capture actions" });
  fireEvent.click(trigger);
  const clearButton = await screen.findByRole("button", {
    name: "Clear view",
  });
  const closeButton = screen.getByRole("button", { name: "Stop capture" });
  expect((clearButton as HTMLButtonElement).disabled).toBe(true);
  expect((closeButton as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(clearButton);
  fireEvent.click(closeButton);
  expect(clear).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));
  expect(add).toHaveBeenCalledWith(trigger);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("mobile disconnect returns to connections without clearing or closing", async () => {
  const disconnect = vi.fn();
  const clear = vi.fn();
  const close = vi.fn();
  render(
    <ReceiverControls
      connection={connection}
      retainedItemCount={2}
      onClear={clear}
      onCloseSession={close}
      onDisconnect={disconnect}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Capture actions" }));
  fireEvent.click(
    await screen.findByRole("button", { name: "Disconnect viewer" }),
  );
  expect(disconnect).toHaveBeenCalledOnce();
  expect(clear).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

test("capture deletion requires its own capability and receives the stable trigger", async () => {
  const clear = vi.fn();
  const remove = vi.fn();
  const { rerender } = render(
    <ReceiverControls
      connection={connection}
      retainedItemCount={2}
      onClear={clear}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Capture actions" });
  fireEvent.click(trigger);
  expect(
    screen.queryByRole("button", { name: "Delete captured events" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Clear view" }));
  expect(clear).toHaveBeenCalledOnce();
  expect(remove).not.toHaveBeenCalled();
  rerender(
    <ReceiverControls
      connection={connection}
      retainedItemCount={2}
      onClear={clear}
      onDeleteCapturedEvents={remove}
    />,
  );
  fireEvent.click(trigger);
  fireEvent.click(
    await screen.findByRole("button", { name: "Delete captured events" }),
  );
  expect(remove).toHaveBeenCalledWith(trigger);
  expect(trigger.isConnected).toBe(true);
  expect(clear).toHaveBeenCalledOnce();
});

test("header capture actions keep their place and say why one is unavailable", () => {
  const clear = vi.fn();
  const remove = vi.fn();
  const { rerender } = render(
    <CaptureActionBar
      retainedItemCount={0}
      onClear={clear}
      deleteUnavailableReason="Saved captures keep their events until they expire."
    />,
  );
  expect(
    screen.getByRole("button", { name: "Clear view" }).hasAttribute("disabled"),
  ).toBe(true);
  const unavailable = screen.getByRole("button", {
    name: "Delete captured events",
  });
  expect(unavailable.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(unavailable);
  expect(remove).not.toHaveBeenCalled();
  expect(
    screen
      .getByRole("button", { name: "Stop capture" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  rerender(
    <CaptureActionBar
      retainedItemCount={2}
      onClear={clear}
      onDeleteCapturedEvents={remove}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Clear view" }));
  expect(clear).toHaveBeenCalledOnce();
  const deleteButton = screen.getByRole("button", {
    name: "Delete captured events",
  });
  expect(deleteButton.hasAttribute("aria-disabled")).toBe(false);
  fireEvent.click(deleteButton);
  // The confirmation dialog returns focus to the button that opened it.
  expect(remove).toHaveBeenCalledWith(deleteButton);
});

test("the mobile menu leaves out capture actions while the viewer is connecting", async () => {
  const stop = vi.fn();
  render(
    <ReceiverControls
      connection={connection}
      retainedItemCount={2}
      onClear={vi.fn()}
      onCloseSession={stop}
      onAddReceiver={vi.fn()}
      hideCaptureActions
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Capture actions" }));
  const menu = await screen.findByRole("dialog", { name: "Capture actions" });
  expect(
    within(menu).getByRole("button", { name: "Switch receiver" }),
  ).not.toBeNull();
  expect(
    within(menu).queryByRole("button", { name: "Stop capture" }),
  ).toBeNull();
  expect(
    within(menu).queryByRole("button", { name: "Delete captured events" }),
  ).toBeNull();
});
