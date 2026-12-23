import { replayEnvelopes, defaultFixtures } from "../scripts/replay.ts";
import { EventSource as NodeEventSource } from "eventsource";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { NuqsAdapter } from "nuqs/adapters/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { BrowserRouter } from "react-router";
import { ThemeProvider } from "@/components/theme-provider.tsx";
import { createLocalRetentionBuffer } from "../../../packages/cli/src/commands/local/retention-buffer.ts";
import App from "./App.tsx";
import { sdkException } from "./test-fixtures/sdk-exception.ts";
import { LocalWorkspaceRoute } from "./routes/local-workspace-route.tsx";
import {
  buildApp,
  tryListen,
} from "../../../packages/cli/src/commands/local/server.ts";

const SENTRY_CONTENT_TYPE = "application/x-sentry-envelope";

type EnvelopeOptions = {
  level?: string;
  operation?: string;
  spanId?: string;
  spans?: unknown[];
  statusCode?: number;
  startTimestamp?: number;
  traceId?: string;
  type?: string;
};

function envelope(transaction: string, options: EnvelopeOptions = {}): string {
  return [
    JSON.stringify({ event_id: crypto.randomUUID() }),
    JSON.stringify({ type: options.type ?? "transaction" }),
    JSON.stringify({
      transaction,
      timestamp: 1_700_000_000,
      ...(options.startTimestamp
        ? { start_timestamp: options.startTimestamp }
        : {}),
      ...(options.level ? { level: options.level } : {}),
      ...(options.traceId || options.operation
        ? {
            contexts: {
              trace: {
                ...(options.traceId ? { trace_id: options.traceId } : {}),
                ...(options.spanId ? { span_id: options.spanId } : {}),
                ...(options.operation ? { op: options.operation } : {}),
              },
            },
          }
        : {}),
      ...(options.statusCode
        ? { request: { status_code: options.statusCode } }
        : {}),
      ...(options.spans ? { spans: options.spans } : {}),
    }),
    "",
  ].join("\n");
}

async function startReceiver() {
  return await tryListen(
    buildApp(createLocalRetentionBuffer(10).buffer, { uiActions: true }),
    0,
    "127.0.0.1",
  );
}

async function stopReceiver(
  server: Awaited<ReturnType<typeof startReceiver>>["server"],
) {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    // Node 22 can otherwise wait for old SSE/probe keep-alive sockets during teardown.
    server.closeAllConnections();
  });
}

async function sendEnvelope(
  port: number,
  transaction: string,
  options?: EnvelopeOptions,
) {
  const response = await fetch(`http://127.0.0.1:${port}/stream`, {
    method: "POST",
    headers: { "Content-Type": SENTRY_CONTENT_TYPE },
    body: envelope(transaction, options),
  });
  expect(response.status).toBe(200);
}

async function sendLog(
  port: number,
  body: string,
  logger: string,
  level = "info",
) {
  const response = await fetch(`http://127.0.0.1:${port}/stream`, {
    method: "POST",
    headers: { "Content-Type": SENTRY_CONTENT_TYPE },
    body: [
      JSON.stringify({}),
      JSON.stringify({ type: "log" }),
      JSON.stringify({
        timestamp: 1_700_000_000,
        body,
        level,
        attributes: { "sentry.logger.name": { type: "string", value: logger } },
      }),
      "",
    ].join("\n"),
  });
  expect(response.status).toBe(200);
}

function renderViewer(port: number, path = "/") {
  window.history.replaceState(
    null,
    "",
    `${path}#stream=${encodeURIComponent(`http://127.0.0.1:${port}/stream`)}`,
  );
  return render(
    <ThemeProvider attribute="class" defaultTheme="light">
      <NuqsAdapter>
        <BrowserRouter>
          <LocalWorkspaceRoute>
            <App />
          </LocalWorkspaceRoute>
        </BrowserRouter>
      </NuqsAdapter>
    </ThemeProvider>,
  );
}

function renderBareViewer(path = "/") {
  window.history.replaceState(null, "", path);
  return render(
    <ThemeProvider attribute="class" defaultTheme="light">
      <NuqsAdapter>
        <BrowserRouter>
          <LocalWorkspaceRoute>
            <App />
          </LocalWorkspaceRoute>
        </BrowserRouter>
      </NuqsAdapter>
    </ThemeProvider>,
  );
}

/** A bare visit waits on the landing; connect to the receiver it fills in. */
function connectBareViewer(path = "/") {
  const view = renderBareViewer(path);
  fireEvent.click(screen.getByRole("button", { name: "Connect" }));
  return view;
}

class OpeningEventSource extends EventTarget {
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(_url: string) {
    super();
    queueMicrotask(() => this.onopen?.(new Event("open")));
  }

  close() {}
}

class ControllableEventSource extends EventTarget {
  static instances: ControllableEventSource[] = [];
  onopen: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  closed = false;

  constructor(_url: string) {
    super();
    ControllableEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }
}

/** Open the replacement probe, then the committed replay stream when one is created. */
async function openLatestReceiver() {
  const probe = ControllableEventSource.instances.at(-1)!;
  await act(async () => probe.onopen?.(new Event("open")));
  const current = ControllableEventSource.instances.at(-1)!;
  if (current !== probe)
    await act(async () => current.onopen?.(new Event("open")));
  return current;
}

function viewButton(name: string): HTMLButtonElement {
  const button = screen.queryByRole<HTMLButtonElement>("button", { name });
  if (button) {
    return button;
  }
  fireEvent.click(screen.getByRole("button", { name: "Diagnostics" }));
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

/**
 * Open the viewer on a receiver that holds one item of every kind. Teardown is
 * left to `afterEach` and `onTestFinished`: a test that times out keeps running,
 * so a `cleanup()` in its own `finally` would unmount the next test's viewer.
 */
async function renderMixedSession() {
  const { server, port } = await startReceiver();
  onTestFinished(() => stopReceiver(server));
  renderViewer(port);
  await screen.findByText("Connected to local receiver");
  await sendEnvelope(port, "GET /trace");
  await sendEnvelope(port, "GET /error", { type: "event", level: "error" });
  await sendEnvelope(port, "GET /logs", { type: "log" });
  await sendEnvelope(port, "GET /feedback", { type: "user_report" });
  await sendEnvelope(port, "GET /profile", { type: "profile" });
  await sendEnvelope(port, "GET /sdk", { type: "client_report" });
  await sendEnvelope(port, "GET /ai", { operation: "ai.generate" });
}

function captureAction(name: string): HTMLButtonElement {
  let button = screen.queryByRole("button", { name });
  if (!button) {
    fireEvent.click(
      screen.getAllByRole("button", {
        name: "Capture actions",
      })[0]!,
    );
    button = screen.getByRole("button", { name });
  }
  return button as HTMLButtonElement;
}

function confirmDeleteCapturedEvents() {
  fireEvent.click(captureAction("Delete captured events"));
  fireEvent.click(
    screen.getByRole("button", { name: "Delete captured events" }),
  );
}

describe("local receiver to viewer integration", () => {
  let wideWindow = false;

  beforeEach(() => {
    // Nuqs shares pending URL updates across mounts. Reset them between tests
    // while keeping the real browser adapter for history integration coverage.
    render(<NuqsTestingAdapter>{null}</NuqsTestingAdapter>).unmount();
    window.localStorage.clear();
    window.sessionStorage.clear();
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => true),
    });
    vi.stubGlobal("EventSource", NodeEventSource);
    // A light color scheme. Windows count as narrow unless a test needs the
    // resizable split: it is slow to mount in jsdom and would time out tests
    // that switch views often.
    wideWindow = false;
    vi.stubGlobal("matchMedia", (media: string) => ({
      matches: wideWindow && media.includes("min-width"),
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  test("consumes the connection link without restoring it during view navigation", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    renderBareViewer("/?url=http%3A%2F%2F127.0.0.1%3A8969%2Fstream");
    await act(async () =>
      ControllableEventSource.instances[0]!.onopen?.(new Event("open")),
    );
    fireEvent.click(screen.getByRole("button", { name: "Open traces view" }));
    await waitFor(() => expect(window.location.pathname).toBe("/traces"));
    expect(new URLSearchParams(window.location.search).has("url")).toBe(false);
  });

  test("Clear view only clears this tab and keeps the capture connection open", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    connectBareViewer();
    const source = ControllableEventSource.instances[0]!;
    await act(async () => {
      source.onopen?.(new Event("open"));
      source.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([
            {},
            [[{ type: "event" }, { message: "before local clear" }]],
          ]),
          lastEventId: "before-local-clear",
        }),
      );
    });
    fireEvent.click(captureAction("Clear view"));
    expect(request).not.toHaveBeenCalled();
    expect(source.closed).toBe(false);
    expect(screen.queryByLabelText(/^View event:/)).toBeNull();
    await act(async () =>
      source.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([
            {},
            [[{ type: "event" }, { message: "after local clear" }]],
          ]),
          lastEventId: "after-local-clear",
        }),
      ),
    );
    expect(screen.getByTestId("event-list").textContent).toContain(
      "after local clear",
    );
  });

  test("Switch receiver is a dismissible modal that keeps the live feed and restores focus", async () => {
    const receiver = await startReceiver();
    try {
      renderViewer(receiver.port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(receiver.port, "GET /keep-live");
      await screen.findByLabelText(/^View transaction:/);
      const trigger = screen.getByRole("button", {
        name: "Switch receiver",
      });
      fireEvent.click(trigger);
      const dialog = screen.getByRole("dialog", { name: "Switch receiver" });
      expect(document.body.style.pointerEvents).toBe("none");
      expect(screen.queryByRole("button", { name: "Clear view" })).toBeNull();
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(document.activeElement).toBe(trigger);
      expect(screen.getByTestId("event-list").textContent).toContain(
        "/keep-live",
      );
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      fireEvent.click(trigger);
      const overlay = document.querySelector('[data-slot="dialog-overlay"]')!;
      // Radix registers outside-pointer listeners on the next task.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      fireEvent.pointerDown(overlay, { pointerType: "mouse", button: 0 });
      fireEvent.click(overlay);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    } finally {
      cleanup();
      await stopReceiver(receiver.server);
    }
  });

  test("a failed or cancelled Switch receiver attempt keeps the current stream and events", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();
    const first = ControllableEventSource.instances[0]!;
    await act(async () => {
      first.onopen?.(new Event("open"));
      first.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([
            {},
            [[{ type: "event" }, { message: "keep this event" }]],
          ]),
        }),
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: "http://127.0.0.1:8970/stream" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    const candidate = ControllableEventSource.instances.at(-1)!;
    await act(async () => candidate.onerror?.(new Event("error")));
    expect(first.closed).toBe(false);
    expect(
      screen.getByRole("dialog", { name: "Switch receiver" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("alert", { name: "Receiver connection error" })
        .textContent,
    ).toContain("Could not connect");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    const cancelled = ControllableEventSource.instances.at(-1)!;
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(cancelled.closed).toBe(true);
    await act(async () => cancelled.onopen?.(new Event("open")));
    expect(first.closed).toBe(false);
    expect(screen.getByTestId("event-list").textContent).toContain(
      "keep this event",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("Settings blocks the background, closes on outside click and restores its trigger", async () => {
    vi.stubGlobal("EventSource", OpeningEventSource);
    connectBareViewer();
    await screen.findByText("Connected to local receiver");
    const trigger = screen.getByRole("button", {
      name: "Settings",
    });
    fireEvent.click(trigger);
    expect(document.body.style.pointerEvents).toBe("none");
    expect(screen.queryByRole("button", { name: "Clear view" })).toBeNull();
    const overlay = document.querySelector('[data-slot="dialog-overlay"]')!;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    fireEvent.pointerDown(overlay, { pointerType: "mouse", button: 0 });
    fireEvent.click(overlay);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  test("editing the connection landing prevents a late automatic connection from dismissing it", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    renderBareViewer(
      "/?url=" + encodeURIComponent("http://127.0.0.1:8969/stream"),
    );
    const automatic = ControllableEventSource.instances[0]!;
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: "http://127.0.0.1:8970/stream" },
    });
    expect(automatic.closed).toBe(true);
    await act(async () => automatic.onopen?.(new Event("open")));
    expect(screen.getByLabelText("Receiver endpoint")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await openLatestReceiver();
    await screen.findByText("Connected to local receiver");
  });

  test("appearance Settings remain available without a connected receiver", () => {
    vi.stubGlobal("EventSource", ControllableEventSource);
    renderBareViewer();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByRole("dialog", { name: "Settings" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(
      screen.getByText("This receiver does not provide retention settings."),
    ).not.toBeNull();
  });

  test("Settings changes and persists the viewer theme without reconnecting the receiver", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    renderViewer(8969);
    await act(async () =>
      ControllableEventSource.instances.at(-1)?.onopen?.(new Event("open")),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );
    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(ControllableEventSource.instances).toHaveLength(1);
    expect(ControllableEventSource.instances[0]?.closed).toBe(false);

    cleanup();
    renderViewer(8969);
    await act(async () =>
      ControllableEventSource.instances.at(-1)?.onopen?.(new Event("open")),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    expect(
      screen.getByRole("button", { name: "Dark" }).getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    await waitFor(() =>
      expect(document.documentElement.classList.contains("light")).toBe(true),
    );
    expect(window.localStorage.getItem("theme")).toBe("light");
    fireEvent.click(screen.getByRole("button", { name: "System" }));
    expect(window.localStorage.getItem("theme")).toBe("system");
    expect(
      screen
        .getByRole("button", { name: "System" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(ControllableEventSource.instances).toHaveLength(2);
    expect(ControllableEventSource.instances[1]?.closed).toBe(false);
  });

  test("shows SDK exception titles, causes and stacks in Overview without losing JSON", async () => {
    const { server, port } = await startReceiver();
    try {
      renderViewer(port, "/errors");
      await screen.findByText("Connected to local receiver");
      const response = await fetch(`http://127.0.0.1:${port}/stream`, {
        method: "POST",
        headers: { "Content-Type": SENTRY_CONTENT_TYPE },
        body: ["{}", '{"type":"event"}', JSON.stringify(sdkException)].join(
          "\n",
        ),
      });
      expect(response.status).toBe(200);
      const row = await screen.findByRole("button", {
        name: /^View event:/,
      });
      expect(row.textContent).toContain(
        "TypeError: Cannot read properties of undefined (reading 'total')",
      );
      expect(row.textContent).not.toContain("/checkout");
      const detail = screen.getByTestId("event-detail");
      await waitFor(() => expect(detail.textContent).toContain("submitOrder"));
      expect(detail.textContent).toContain("/app/checkout.ts:42:17");
      expect(detail.textContent).toContain(
        'throw new TypeError("Checkout failed");',
      );
      expect(detail.textContent).toContain("Caused by");
      expect(detail.textContent).toContain(
        "Error: Payment gateway unavailable",
      );
      expect(detail.textContent).toContain("/app/gateway.ts:15:8");
      expect(detail.textContent).not.toContain("No additional event details.");
      const frames = screen.getAllByRole("list", { name: "Stack frames" });
      expect(frames[0]?.textContent.indexOf("submitOrder")).toBeLessThan(
        frames[0]!.textContent.indexOf("runMain"),
      );
      fireEvent.click(screen.getByRole("tab", { name: "JSON" }));
      await waitFor(() =>
        expect(screen.getByTestId("highlighted-json").textContent).toContain(
          '"exception"',
        ),
      );
      expect(
        JSON.parse(screen.getByTestId("highlighted-json").textContent),
      ).toEqual({ ...sdkException, type: "event" });
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("shows message-only SDK errors in the title and Overview", async () => {
    const { server, port } = await startReceiver();
    try {
      renderViewer(port, "/errors");
      await screen.findByText("Connected to local receiver");
      await fetch(`http://127.0.0.1:${port}/stream`, {
        method: "POST",
        headers: { "Content-Type": SENTRY_CONTENT_TYPE },
        body: [
          "{}",
          '{"type":"event"}',
          JSON.stringify({
            level: "error",
            message: "Checkout rejected",
            transaction: "POST /checkout",
            request: { url: "https://example.test/checkout" },
          }),
        ].join("\n"),
      });
      const row = await screen.findByRole("button", {
        name: /^View event:/,
      });
      expect(row.textContent).toContain("Checkout rejected");
      const detail = screen.getByTestId("event-detail");
      expect(detail.textContent).toContain("Message");
      expect(detail.textContent).toContain("Checkout rejected");
      expect(detail.textContent).not.toContain("No additional event details.");
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("System appearance follows live device changes while explicit choices stay fixed", async () => {
    let prefersDark = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return prefersDark;
      },
      media: query,
      addListener: (listener: (event: MediaQueryListEvent) => void) =>
        listeners.add(listener),
      removeListener: (listener: (event: MediaQueryListEvent) => void) =>
        listeners.delete(listener),
    }));
    const changeSystemTheme = async (dark: boolean) => {
      prefersDark = dark;
      await act(async () => {
        const event = Object.assign(new Event("change"), {
          matches: dark,
          media: "(prefers-color-scheme: dark)",
        }) as MediaQueryListEvent;
        for (const listener of listeners) listener(event);
      });
    };
    window.localStorage.setItem("theme", "system");
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    renderViewer(8969);
    await act(async () =>
      ControllableEventSource.instances[0]?.onopen?.(new Event("open")),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(screen.getByText("System appearance: Light")).not.toBeNull();
    await changeSystemTheme(true);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(screen.getByText("System appearance: Dark")).not.toBeNull();
    await changeSystemTheme(false);
    expect(document.documentElement.classList.contains("light")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    await changeSystemTheme(true);
    await changeSystemTheme(false);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "System" }));
    expect(document.documentElement.classList.contains("light")).toBe(true);
    expect(ControllableEventSource.instances).toHaveLength(1);
    expect(ControllableEventSource.instances[0]?.closed).toBe(false);
    expect(window.localStorage.getItem("theme")).toBe("system");
  });

  test("keeps the selected live transaction open in the detail pane", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");

      const shell = screen.getByTestId("app-shell");
      expect(shell.className).not.toContain("px-");
      expect(shell.className).not.toContain("py-");
      expect(screen.queryByLabelText("Capture context")).not.toBeNull();

      await sendEnvelope(port, "GET /live");
      await screen.findByLabelText(/^View transaction:/);
      await sendEnvelope(port, "GET /live-2");

      await waitFor(() => {
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(2);
      });
      const eventList = screen.getByTestId("event-list");
      expect(eventList.className).toContain("flex-1");
      expect(eventList.className).not.toContain("max-h-[42rem]");
      expect(
        screen.getByRole("complementary", { name: "Events list" }),
      ).not.toBeNull();
      const detail = screen.getByTestId("event-detail");
      expect(detail.textContent).toContain("GET /live");
      expect(detail.textContent).not.toContain("GET /live-2");
      expect(detail.textContent).not.toContain("GETGET /live");

      const events = screen.getAllByLabelText(/^View transaction:/);
      fireEvent.click(events[1]!);

      await waitFor(() => {
        expect(screen.getByTestId("event-detail").textContent).toContain(
          "GET /live-2",
        );
      });
      expect(screen.getByRole("tab", { name: "Overview" })).not.toBeNull();
      fireEvent.click(screen.getByRole("tab", { name: "JSON" }));
      const code = screen.getByTestId("highlighted-json");
      expect(code.textContent).toContain("GET /live-2");
      fireEvent.click(screen.getByRole("button", { name: "Copy JSON" }));
      expect(
        await screen.findByRole("status", { name: "JSON copied" }),
      ).not.toBeNull();
      await waitFor(() => {
        expect(
          screen.getByTestId("highlighted-json").querySelector(".shiki"),
        ).not.toBeNull();
      });
      fireEvent.click(events[0]!);
      fireEvent.click(screen.getByRole("tab", { name: "JSON" }));
      expect(
        screen.getByRole("button", { name: "Copy JSON" }).textContent,
      ).toContain("Copy JSON");
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("keeps capture context separate from labelled sidebar actions", async () => {
    const { server, port } = await startReceiver();
    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /dock");
      await screen.findByLabelText(/^View transaction:/);
      // The capture state lives in the sidebar, above Switch receiver and
      // Settings, and no longer in the capture header.
      const sidebar = screen.getByLabelText("Workspace navigation");
      expect(
        within(sidebar).getByRole("status", { name: "Capture state" })
          .textContent,
      ).toBe("Capturing");
      expect(
        screen.getByLabelText("Capture context").textContent,
      ).not.toContain("Capturing");
      expect(
        screen.getAllByRole("button", { name: "Search this session" }),
      ).not.toHaveLength(0);
      fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
      expect(
        screen.getByRole("button", { name: "Open events view" }).className,
      ).toContain("justify-center");
      fireEvent.click(captureAction("Switch receiver"));
      expect(
        await screen.findByRole("dialog", { name: "Switch receiver" }),
      ).not.toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("offers a useful connection landing for a bare viewer visit", () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    renderBareViewer();

    expect(screen.getByAltText("Sentry CLI")).not.toBeNull();
    expect(screen.getByRole("banner").textContent).not.toContain(
      "Receiver setup",
    );
    expect(
      screen.queryByRole("searchbox", { name: "Search this session" }),
    ).toBeNull();
    expect(screen.queryByLabelText("Workspace navigation")).toBeNull();
    // A plain visit waits for Connect instead of trying the receiver.
    expect(ControllableEventSource.instances).toHaveLength(0);
    expect(
      screen.queryByRole("status", { name: "Checking receiver" }),
    ).toBeNull();
    expect(
      screen.queryByRole("alert", { name: "Receiver connection error" }),
    ).toBeNull();
    expect(screen.queryByText("Advanced connection")).toBeNull();
    const endpoint =
      screen.getByLabelText<HTMLInputElement>("Receiver endpoint");
    expect(endpoint.value).toBe("http://localhost:8969/stream");
    const connectButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Connect",
    });
    expect(connectButton.disabled).toBe(false);
    expect(connectButton.getAttribute("aria-busy")).toBe("false");
    expect(
      screen.getByRole("heading", { name: "Connect to a running app" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Copy local run command" }),
    ).not.toBeNull();
  });

  test("replays bundled envelopes through the receiver into every investigation view", async () => {
    const { server, port } = await startReceiver();
    const urlStatics: Partial<typeof URL> = URL;
    const originalCreate = urlStatics.createObjectURL?.bind(URL);
    const originalRevoke = urlStatics.revokeObjectURL?.bind(URL);
    URL.createObjectURL = () => "blob:fixture";
    URL.revokeObjectURL = () => {};
    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      expect(
        await replayEnvelopes({
          endpoint: `http://127.0.0.1:${port}/stream`,
          fixtures: defaultFixtures,
          compression: "gzip",
        }),
      ).toBe(9);
      await waitFor(() =>
        expect(screen.getByTestId("event-list").textContent).toContain(
          "/checkout",
        ),
      );
      fireEvent.click(viewButton("Open queries view"));
      const query = await screen.findByRole("button", {
        name: "SELECT id, total FROM orders WHERE user_id = ?",
      });
      fireEvent.click(query);
      expect(
        screen.getByRole("region", { name: "Database queries executions" })
          .textContent,
      ).toContain("Captured executions · 2");
      fireEvent.click(
        screen.getAllByRole("button", { name: /GET \/checkout.*ms/ })[0]!,
      );
      expect(
        await screen.findByRole("region", { name: "Span detail" }),
      ).toBeDefined();
      fireEvent.click(viewButton("Open resources view"));
      expect(
        await screen.findByRole("button", {
          name: "http://localhost:3000/checkout.js",
        }),
      ).toBeDefined();
      fireEvent.click(viewButton("Open web vitals view"));
      expect(
        await screen.findByRole("img", {
          name: /LCP: 3200 ms, Needs improvement/,
        }),
      ).toBeDefined();
      fireEvent.click(viewButton("Open ai view"));
      expect(await screen.findByText("Order 42 ships tomorrow.")).toBeDefined();
      fireEvent.click(viewButton("Open profiles view"));
      expect(
        await screen.findByRole("table", { name: "Profile functions" }),
      ).toBeDefined();
      fireEvent.change(screen.getByLabelText("Visualization"), {
        target: { value: "sunburst" },
      });
      expect(
        screen.getByRole("group", { name: "sunburst profile visualization" }),
      ).toBeDefined();
      fireEvent.click(viewButton("Open attachments view"));
      expect(
        await screen.findByRole("heading", { name: "notes.txt", level: 3 }),
      ).toBeDefined();
      fireEvent.click(
        screen.getAllByRole("button", { name: /^View attachment:/ })[3]!,
      );
      const image = await screen.findByRole("img", { name: "pixel.png" });
      expect(image.getAttribute("src")).toMatch(/^blob:/);
      fireEvent.click(viewButton("Open sdks view"));
      expect(await screen.findByText("sentry.javascript.node")).toBeDefined();
    } finally {
      cleanup();
      Object.assign(URL, {
        createObjectURL: originalCreate,
        revokeObjectURL: originalRevoke,
      });
      await stopReceiver(server);
    }
  }, 15_000);

  test("parameterized text attachments follow the real receiver's base64 wire encoding", async () => {
    const { server, port } = await startReceiver();
    const observer = new NodeEventSource(`http://127.0.0.1:${port}/stream`);
    try {
      const received = new Promise<string>((resolve) =>
        observer.addEventListener(
          SENTRY_CONTENT_TYPE,
          (event) => resolve(event.data),
          { once: true },
        ),
      );
      await new Promise<void>((resolve, reject) => {
        observer.onopen = () => resolve();
        observer.onerror = reject;
      });
      renderViewer(port, "/attachments");
      await screen.findByText("Connected to local receiver");
      const content = "héllo";
      const header = {
        type: "attachment",
        filename: "charset.txt",
        content_type: "text/plain; charset=utf-8",
        length: new TextEncoder().encode(content).byteLength,
      };
      const response = await fetch(`http://127.0.0.1:${port}/stream`, {
        method: "POST",
        headers: { "Content-Type": SENTRY_CONTENT_TYPE },
        body: `{}\n${JSON.stringify(header)}\n${content}\n`,
      });
      expect(response.status).toBe(200);
      const wire = JSON.parse(await received) as [
        unknown,
        [[unknown, { data: string }]],
      ];
      expect(wire[1][0][1].data).toBe(Buffer.from(content).toString("base64"));
      expect(await screen.findByText(content)).toBeDefined();
    } finally {
      observer.close();
      cleanup();
      await stopReceiver(server);
    }
  });

  // One test per view: finding a sidebar button by role is slow in jsdom, and
  // all views in one test came close to the time limit on Windows.
  test.each([
    ["events", /^View transaction:/],
    ["errors", /^View event:/],
    ["logs", /^View log:/],
    ["feedback", /^View user report:/],
    ["envelopes", /^View envelope:/],
    ["profiles", /^View profile:/],
    ["sdks", /^View client report:/],
    ["ai", /^View transaction:/],
  ])(
    "renders the %s view from a receiver-backed telemetry session",
    async (view, event) => {
      await renderMixedSession();
      fireEvent.click(viewButton(`Open ${view} view`));
      expect((await screen.findAllByLabelText(event)).length).toBeGreaterThan(
        0,
      );
    },
  );

  test("renders the traces view from a receiver-backed telemetry session", async () => {
    await renderMixedSession();
    fireEvent.click(viewButton("Open traces view"));
    expect(
      await screen.findByRole("region", { name: "Trace waterfall" }),
    ).not.toBeNull();
  });

  test("a custom receiver shows under Recent receivers after a reload and reconnects from there", async () => {
    const { server, port } = await startReceiver();
    const receiver = `http://127.0.0.1:${port}/stream`;

    try {
      renderBareViewer();
      fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
        target: { value: receiver },
      });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      await screen.findByText("Connected to local receiver");
      cleanup();

      renderBareViewer();
      expect(
        screen.getByLabelText<HTMLInputElement>("Receiver endpoint").value,
      ).toBe("http://localhost:8969/stream");
      fireEvent.click(
        screen.getByRole("button", { name: `Connect to ${receiver}` }),
      );
      await screen.findByText("Connected to local receiver");
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("editing a failed landing clears its stale connection error without reconnecting", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();
    const source = ControllableEventSource.instances[0]!;
    await act(async () => source.onerror?.(new Event("error")));
    await screen.findByRole("alert", { name: "Receiver connection error" });
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: "http://127.0.0.1:8970/stream" },
    });
    expect(
      screen.queryByRole("alert", { name: "Receiver connection error" }),
    ).toBeNull();
    expect(ControllableEventSource.instances).toHaveLength(1);
    await act(async () => source.onerror?.(new Event("error")));
    expect(
      screen.queryByRole("alert", { name: "Receiver connection error" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await openLatestReceiver();
    await screen.findByText("Connected to local receiver");
  });

  test("an ignored remote query does not connect", () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    renderBareViewer(
      "/?url=" + encodeURIComponent("https://remote.example/stream"),
    );
    expect(ControllableEventSource.instances).toHaveLength(0);
    expect(
      screen.getByRole("heading", { name: "Capture a local session" }),
    ).not.toBeNull();
  });

  test.each([true, false])(
    "a reload after a scoped link waits on the landing (success: %s)",
    async (success) => {
      ControllableEventSource.instances = [];
      vi.stubGlobal("EventSource", ControllableEventSource);
      const streamUrl = "http://127.0.0.1:8969/stream/new-run?cap=read";
      renderBareViewer("/#stream=" + encodeURIComponent(streamUrl));
      const source = ControllableEventSource.instances[0]!;
      await act(async () => {
        if (success) source.onopen?.(new Event("open"));
        else source.onerror?.(new Event("error"));
      });
      expect(window.location.hash).toBe("");
      cleanup();
      renderBareViewer();
      expect(ControllableEventSource.instances).toHaveLength(1);
      expect(
        screen.getByRole("heading", { name: "Capture a local session" }),
      ).not.toBeNull();
      if (success) {
        fireEvent.click(screen.getByRole("button", { name: "Connect" }));
        await openLatestReceiver();
        expect(
          screen.getByRole("heading", { name: "No events captured" }),
        ).not.toBeNull();
      }
    },
  );

  test("clear ignores pre-reset deliveries and reconnects without replacing the workspace shell", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    let completeReset: ((response: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            completeReset = resolve;
          }),
      ),
    );
    renderBareViewer(
      "/#stream=" +
        encodeURIComponent(
          "http://127.0.0.1:8969/stream/reset-run?cap=reset-test",
        ),
    );
    const source = ControllableEventSource.instances[0]!;
    const deliver = (message: string, id: string) =>
      source.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([{}, [[{ type: "event" }, { message }]]]),
          lastEventId: id,
        }),
      );
    await act(async () => {
      source.onopen?.(new Event("open"));
      deliver("before reset", "before");
    });
    const shell = screen.getByRole("complementary", {
      name: "Workspace navigation",
    });
    confirmDeleteCapturedEvents();
    await act(async () => deliver("stale queued event", "stale"));
    expect(screen.queryByText("stale queued event")).toBeNull();
    expect(
      screen.getByRole("complementary", { name: "Workspace navigation" }),
    ).toBe(shell);
    await act(async () => completeReset?.(new Response(null, { status: 204 })));
    expect(ControllableEventSource.instances).toHaveLength(2);
    expect(
      screen.getByRole("complementary", { name: "Workspace navigation" }),
    ).toBe(shell);
  });

  test.each(["http", "network", "reconnecting"])(
    "failed %s clear keeps an empty workspace recoverable",
    async (failure) => {
      ControllableEventSource.instances = [];
      vi.stubGlobal("EventSource", ControllableEventSource);
      const request = vi.fn();
      if (failure === "network")
        request.mockRejectedValue(new TypeError("Network unavailable"));
      else request.mockResolvedValue(new Response(null, { status: 403 }));
      vi.stubGlobal("fetch", request);
      renderBareViewer(
        "/#stream=" +
          encodeURIComponent(
            "http://127.0.0.1:8969/stream/clear-failed?cap=read",
          ),
      );
      const source = ControllableEventSource.instances[0]!;
      await act(async () => {
        source.onopen?.(new Event("open"));
        source.dispatchEvent(
          new MessageEvent(SENTRY_CONTENT_TYPE, {
            data: JSON.stringify([
              {},
              [[{ type: "event" }, { message: "before clear" }]],
            ]),
            lastEventId: "before-clear",
          }),
        );
      });
      if (failure === "reconnecting") {
        await act(async () => source.onerror?.(new Event("error")));
        fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
      }
      const sidebar = screen.getByRole("complementary", {
        name: "Workspace navigation",
      });
      confirmDeleteCapturedEvents();
      await screen.findByText(
        "This view is empty, but the receiver could not delete its captured events.",
      );
      expect(
        screen.getByRole("complementary", { name: "Workspace navigation" }),
      ).toBe(sidebar);
      expect(source.closed).toBe(true);
      expect(screen.queryByText("Waiting for events")).toBeNull();
      expect(
        screen.getByRole("heading", { name: "No events displayed" }),
      ).not.toBeNull();
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Reconnect",
        }).disabled,
      ).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
      const reconnected = await openLatestReceiver();
      expect(reconnected).not.toBe(source);
      await act(async () =>
        reconnected.dispatchEvent(
          new MessageEvent(SENTRY_CONTENT_TYPE, {
            data: JSON.stringify([
              {},
              [[{ type: "event" }, { message: "after reconnect" }]],
            ]),
            lastEventId: "after-reconnect",
          }),
        ),
      );
      await screen.findByRole("button", { name: /^View event:/ });
      expect(screen.getByTestId("event-list").textContent).toContain(
        "after reconnect",
      );
      expect(
        screen.queryByRole("heading", { name: "Receiver disconnected" }),
      ).toBeNull();
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  test("unchanged Switch receiver retries a disconnected scoped session without losing its events or selection", async () => {
    const stream = "http://127.0.0.1:8969/stream/selected-run?cap=session-test";
    const requestedStreams: string[] = [];
    ControllableEventSource.instances = [];
    vi.stubGlobal(
      "EventSource",
      class extends ControllableEventSource {
        constructor(url: string) {
          super(url);
          requestedStreams.push(url);
        }
      },
    );
    renderBareViewer("/#stream=" + encodeURIComponent(stream));
    const source = ControllableEventSource.instances[0]!;
    await act(async () => {
      source.onopen?.(new Event("open"));
      source.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([
            {},
            [
              [
                { type: "event" },
                { message: "kept scoped event", level: "error" },
              ],
            ],
          ]),
          lastEventId: "kept-scoped",
        }),
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Open errors view" }));
    await screen.findByRole("heading", { name: "Errors" });
    fireEvent.click(screen.getByRole("tab", { name: "JSON" }));
    await act(async () => source.onerror?.(new Event("error")));
    await screen.findByText("Connection lost", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));
    expect(
      screen.getByLabelText<HTMLInputElement>("Receiver endpoint").value,
    ).toBe("http://127.0.0.1:8969/stream");
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await openLatestReceiver();
    await screen.findByText("Connected to local receiver");
    expect(screen.getByRole("heading", { name: "Errors" })).not.toBeNull();
    expect(screen.getByTestId("event-detail").textContent).toContain(
      "kept scoped event",
    );
    expect(
      screen.getByRole("tab", { name: "JSON" }).getAttribute("aria-selected"),
    ).toBe("true");
    const reconnected = new URL(requestedStreams.at(-1)!);
    expect(reconnected.pathname).toBe(new URL(stream).pathname);
    expect(reconnected.searchParams.get("cap")).toBe("session-test");
  });

  test("editing a replacement keeps the disconnected feed's error after closing the modal", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();
    const source = ControllableEventSource.instances[0]!;
    await act(async () => {
      source.onopen?.(new Event("open"));
      source.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([
            {},
            [[{ type: "event" }, { message: "kept event" }]],
          ]),
          lastEventId: "kept",
        }),
      );
      source.onerror?.(new Event("error"));
    });
    await screen.findByText("Connection lost", { exact: true });
    const error =
      "Could not connect to localhost:8969. Make sure sentry local is running, then try again.";
    expect(screen.getByText(error)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: "http://127.0.0.1:8970/stream" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByText(error)).not.toBeNull();
    expect(screen.getByTestId("event-detail").textContent).toContain(
      "kept event",
    );
  });

  test("keeps endpoint validation visible after a failed receiver has been stopped", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();

    const source = ControllableEventSource.instances[0];
    expect(source).toBeDefined();
    await act(async () => source?.onerror?.(new Event("error")));
    await screen.findByRole("alert", { name: "Receiver connection error" });

    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: "http://receiver.example/stream" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(screen.getByRole("alert").textContent).toContain(
      "Enter a loopback stream or an HTTPS remote stream",
    );

    await act(async () => source?.onerror?.(new Event("error")));
    expect(screen.getByRole("alert").textContent).toContain(
      "Enter a loopback stream or an HTTPS remote stream",
    );
  });

  test("stops an unanswered receiver attempt after ten seconds", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    vi.useFakeTimers();

    try {
      connectBareViewer();

      const initialSource = ControllableEventSource.instances[0];
      expect(initialSource).toBeDefined();
      await act(async () => initialSource?.onerror?.(new Event("error")));
      fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
        target: { value: "http://127.0.0.1:8970/stream" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));

      const source = ControllableEventSource.instances[1];
      expect(source).toBeDefined();
      const connectingButton = screen.getByRole<HTMLButtonElement>("button", {
        name: "Connecting to receiver",
      });
      expect(connectingButton.disabled).toBe(true);
      expect(connectingButton.getAttribute("aria-busy")).toBe("true");

      await act(async () => {
        vi.advanceTimersByTime(10_000);
      });

      expect(source?.closed).toBe(true);
      expect(
        screen.getByRole("alert", { name: "Receiver connection error" })
          .textContent,
      ).toContain("Connection timed out after 10 seconds");
      expect(
        screen.getByRole<HTMLButtonElement>("button", { name: "Connect" })
          .disabled,
      ).toBe(false);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  test("keeps receiver selection open when an event arrives during editing", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();

    const source = ControllableEventSource.instances[0];
    expect(source).toBeDefined();
    await act(async () => source?.onopen?.(new Event("open")));
    await screen.findByText("Connected to local receiver");
    fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));

    await act(async () => {
      source?.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([
            {},
            [
              [
                { type: "transaction" },
                { transaction: "GET /arrived-while-editing" },
              ],
            ],
          ]),
        }),
      );
    });

    expect(screen.getByLabelText("Receiver endpoint")).not.toBeNull();
  });

  test("keeps workspace navigation visible while reconnecting", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();

    const source = ControllableEventSource.instances[0];
    expect(source).toBeDefined();
    await act(async () => source?.onopen?.(new Event("open")));
    await screen.findByText("Connected to local receiver");

    fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: "http://127.0.0.1:8970/stream" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    expect(screen.getByLabelText("Workspace navigation")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Connecting to receiver" }),
    ).not.toBeNull();
  });

  test("keeps a healthy receiver open after an invalid replacement endpoint", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();

    const source = ControllableEventSource.instances[0];
    expect(source).toBeDefined();
    await act(async () => source?.onopen?.(new Event("open")));
    await screen.findByText("Connected to local receiver");
    fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: "http://receiver.example/stream" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));

    expect(source?.closed).toBe(false);
    expect(
      screen.getAllByText("Connected to local receiver", { exact: true })[0],
    ).not.toBeNull();
  });

  test("replays an envelope buffered before the viewer opens", async () => {
    const { server, port } = await startReceiver();

    try {
      await sendEnvelope(port, "GET /buffered");
      renderViewer(port);

      await screen.findByText("Connected to local receiver");
      expect((await screen.findByTestId("event-detail")).textContent).toContain(
        "GET /buffered",
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("does not mark the receiver replay as new events", async () => {
    const { server, port } = await startReceiver();

    try {
      await sendEnvelope(port, "GET /buffered-first");
      await sendEnvelope(port, "GET /buffered-second");
      renderViewer(port);

      await waitFor(() => {
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(2);
      });
      expect(
        screen.queryByRole("button", { name: /View .* new event/ }),
      ).toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("keeps Live Activity unfiltered and uses the sidebar for event classes", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /healthy");
      await sendEnvelope(port, "GET /broken", {
        type: "event",
        level: "error",
      });

      await screen.findByLabelText(/^View transaction:/);
      await screen.findByLabelText(/^View event:/);

      expect(screen.queryByLabelText("Filter events")).toBeNull();
      expect(screen.getByLabelText(/^View transaction:/).textContent).toContain(
        "/healthy",
      );
      expect(screen.getByLabelText(/^View event:/).textContent).toContain(
        "/broken",
      );

      fireEvent.click(screen.getByRole("button", { name: "Open errors view" }));
      expect(screen.queryByLabelText(/^View transaction:/)).toBeNull();
      expect(screen.getByLabelText(/^View event:/).textContent).toContain(
        "/broken",
      );

      await sendEnvelope(port, "GET /another-healthy");
      await waitFor(() => {
        expect(
          screen.getByRole("button", { name: "Open events view" }).textContent,
        ).toContain("3");
      });
      expect(
        screen.queryByRole("button", { name: /View 1 new event/ }),
      ).toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("uses the collapsible workspace sidebar to focus an observability view", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /healthy");
      await sendEnvelope(port, "GET /broken", {
        type: "event",
        level: "error",
      });

      await screen.findByLabelText(/^View event:/);
      expect(
        screen.getByRole("button", { name: "Open events view" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", { name: "Open errors view" }).textContent,
      ).toContain("1");

      fireEvent.click(screen.getByRole("button", { name: "Open errors view" }));
      expect(
        screen
          .getByRole("button", { name: "Open errors view" })
          .getAttribute("aria-current"),
      ).toBe("page");
      expect(screen.getAllByLabelText(/^View [a-z ]+:/)).toHaveLength(1);

      fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
      expect(
        screen.getByRole("button", { name: "Expand sidebar" }),
      ).not.toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("restores the collapsed sidebar after a refresh", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));

      expect(
        window.localStorage.getItem("sentry.local.sidebar-collapsed"),
      ).toBe("true");

      cleanup();
      renderViewer(port);

      expect(
        await screen.findByRole("button", { name: "Expand sidebar" }),
      ).not.toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("keeps raw received envelopes available outside the live event feed", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /raw-envelope");
      await screen.findByLabelText(/^View transaction:/);

      fireEvent.click(viewButton("Open envelopes view"));

      expect(viewButton("Open envelopes view").textContent).toContain("1");
      fireEvent.click(screen.getByLabelText(/^View envelope:/));
      expect(
        screen.getByRole("heading", { name: "Raw envelope" }),
      ).not.toBeNull();
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "Envelope",
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("offers new raw envelopes after the Envelopes view has been read", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /first-envelope");
      await screen.findByLabelText(/^View transaction:/);

      fireEvent.click(viewButton("Open envelopes view"));
      fireEvent.click(await screen.findByLabelText(/^View envelope:/));
      await sendEnvelope(port, "GET /second-envelope");

      expect(
        await screen.findByRole("button", { name: "View 1 new envelope" }),
      ).not.toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("enables clearing when only raw envelopes are retained", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();

    const source = ControllableEventSource.instances[0];
    expect(source).toBeDefined();
    await act(async () => source?.onopen?.(new Event("open")));
    await screen.findByText("Connected to local receiver");

    await act(async () => {
      source?.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([{}, []]),
          lastEventId: "raw-only-envelope",
        }),
      );
    });

    fireEvent.click(viewButton("Open envelopes view"));
    expect(await screen.findByLabelText(/^View envelope:/)).not.toBeNull();
    fireEvent.click(captureAction("Clear view"));
    expect(captureAction("Clear view").disabled).toBe(true);
  });

  test("preserves undecodable raw envelopes and clears their stale alert with the feed", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
    );
    connectBareViewer();
    const source = ControllableEventSource.instances[0];
    await act(async () => {
      source?.onopen?.(new Event("open"));
      source?.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: "undecodable",
          lastEventId: "raw-broken",
        }),
      );
    });
    await screen.findByText("Received an event that could not be decoded.");
    fireEvent.click(viewButton("Open envelopes view"));
    await screen.findByLabelText(/^View envelope:/);
    fireEvent.click(captureAction("Clear view"));
    await waitFor(() =>
      expect(
        screen.queryByText("Received an event that could not be decoded."),
      ).toBeNull(),
    );
    expect(captureAction("Clear view").disabled).toBe(true);
  });

  test("replays more than 500 retained envelopes and applies a real runtime update", async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
      const target = args[0];
      const url = new URL(target instanceof Request ? target.url : target);
      if (url.pathname === "/retention" && args[1]?.method === "POST") {
        // Valid request latency can exceed Testing Library's one-second default.
        // Keep the real HTTP request and receiver mutation behind this delay.
        await new Promise((resolve) => setTimeout(resolve, 1250));
      }
      return await realFetch(...args);
    });
    const retention = createLocalRetentionBuffer(1000);
    const receiver = await tryListen(
      buildApp(retention.buffer, { uiActions: true, retention }),
      0,
      "127.0.0.1",
    );
    try {
      // Initial metadata must precede replay, otherwise the viewer's default clips history.
      // Keep real HTTP ingestion without serializing 501 network round trips.
      for (let offset = 0; offset < 501; offset += 16) {
        // oxlint-disable-next-line no-await-in-loop -- sends batches in order, so earlier envelopes arrive first
        await Promise.all(
          Array.from({ length: Math.min(16, 501 - offset) }, (_, index) =>
            sendEnvelope(receiver.port, `retained-${offset + index}`),
          ),
        );
      }
      renderViewer(receiver.port, "/explorer/events");
      fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
      // Role queries over hundreds of aria-hidden background rows are costly in
      // jsdom and can starve this real receiver's request timeout on CI workers.
      const settings = within(screen.getByRole("dialog", { name: "Settings" }));
      await settings.findByText(
        /501 envelopes currently retained/,
        {},
        { timeout: 10000 },
      );
      fireEvent.change(settings.getByLabelText("Envelope limit"), {
        target: { value: "2000" },
      });
      fireEvent.click(
        settings.getByRole("button", { name: "Apply envelope limit" }),
      );
      expect(
        (
          await settings.findByRole<HTMLButtonElement>("button", {
            name: "Applying…",
          })
        ).disabled,
      ).toBe(true);
      // The edited input is already 2000 while the HTTP mutation is pending.
      expect(
        settings.getByLabelText<HTMLInputElement>("Envelope limit").value,
      ).toBe("2000");
      expect(retention.getSettings().maxEnvelopes).toBe(1000);
      // Await completion, allowing the receiver's five-second request timeout
      // plus scheduling overhead, before checking its committed configuration.
      const apply = await settings.findByRole(
        "button",
        { name: "Apply envelope limit" },
        { timeout: 6000 },
      );
      expect((apply as HTMLButtonElement).disabled).toBe(false);
      expect(settings.queryByRole("alert")).toBeNull();
      expect(
        settings.getByText(/501 envelopes currently retained/),
      ).not.toBeNull();
      expect(retention.getSettings()).toEqual({
        maxEnvelopes: 2000,
        retainedEnvelopes: 501,
      });
      await sendEnvelope(receiver.port, "after-growth");
      await settings.findByText(
        /502 envelopes currently retained/,
        {},
        { timeout: 10000 },
      );
    } finally {
      cleanup();
      await stopReceiver(receiver.server);
    }
  }, 60000);

  test("updates live retention without clearing events or replacing the stream", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ maxEnvelopes: 1000, retainedEnvelopes: 2 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    connectBareViewer();
    const source = ControllableEventSource.instances[0];
    await act(async () => source?.onopen?.(new Event("open")));
    await act(async () => {
      source?.dispatchEvent(
        new MessageEvent("sentry.local.retention", {
          data: JSON.stringify({ maxEnvelopes: 500 }),
        }),
      );
      for (const id of ["one", "two"])
        source?.dispatchEvent(
          new MessageEvent(SENTRY_CONTENT_TYPE, {
            data: JSON.stringify([
              {},
              [[{ type: "event" }, { message: `retained ${id}` }]],
            ]),
            lastEventId: id,
          }),
        );
    });
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    fireEvent.change(screen.getByLabelText("Envelope limit"), {
      target: { value: "1" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Apply envelope limit" }),
    );
    await screen.findByText(
      /Cannot lower the limit below 2 retained envelopes/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Envelope limit"), {
      target: { value: "1000" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Apply envelope limit" }),
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () =>
      source?.dispatchEvent(
        new MessageEvent("sentry.local.retention", {
          data: JSON.stringify({ maxEnvelopes: 1000 }),
        }),
      ),
    );
    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLInputElement>("Envelope limit").value,
      ).toBe("1000"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Settings" }),
      ),
    );
    const clearButton = captureAction("Clear view");
    clearButton.focus();
    expect(document.activeElement).toBe(clearButton);
    fireEvent.blur(clearButton);
    expect(
      screen.getAllByRole("button", { name: /^View event:/ }),
    ).toHaveLength(2);
    expect(source?.closed).toBe(false);
    expect(ControllableEventSource.instances).toHaveLength(1);
  });

  test("requires reconnection before changing a disconnected receiver's retention", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();
    const source = ControllableEventSource.instances[0];
    await act(async () => {
      source?.onopen?.(new Event("open"));
      source?.dispatchEvent(
        new MessageEvent("sentry.local.retention", {
          data: '{"maxEnvelopes":1000}',
        }),
      );
      source?.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([
            {},
            [[{ type: "event" }, { message: "kept" }]],
          ]),
          lastEventId: "kept",
        }),
      );
      source?.onerror?.(new Event("error"));
    });
    fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
    await screen.findByText(
      "Reconnect to this receiver to change history capacity.",
    );
    expect(
      screen.queryByRole("button", { name: "Apply envelope limit" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: /^View event:/ })).not.toBeNull();
  });

  test("keeps closed retention read-only while its archive replay connects and opens", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderBareViewer(
      "/#stream=" +
        encodeURIComponent("http://127.0.0.1:8969/stream/closed-run?cap=read"),
    );
    const source = ControllableEventSource.instances[0]!;
    const retained = () =>
      new MessageEvent("sentry.local.session", {
        data: '{"state":"retained"}',
      });
    await act(async () => {
      source.onopen?.(new Event("open"));
      source.dispatchEvent(
        new MessageEvent("sentry.local.retention", {
          data: '{"maxEnvelopes":1000}',
        }),
      );
      source.dispatchEvent(retained());
    });
    await screen.findByText("Saved capture", { exact: true });
    fireEvent.click(screen.getByRole("button", { name: "Reload capture" }));
    const replay = ControllableEventSource.instances.at(-1)!;
    expect(replay).not.toBe(source);
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const assertReadOnly = () => {
      expect(
        screen.getByText("History capacity is read-only for saved captures."),
      ).not.toBeNull();
      expect(screen.queryByLabelText("Envelope limit")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Apply envelope limit" }),
      ).toBeNull();
    };
    assertReadOnly();
    await act(async () => replay.onopen?.(new Event("open")));
    assertReadOnly();
    await act(async () => replay.dispatchEvent(retained()));
    assertReadOnly();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test.each([false, true])(
    "ignores delayed retention responses after newer metadata (switch receiver: %s)",
    async (switchReceiver) => {
      ControllableEventSource.instances = [];
      vi.stubGlobal("EventSource", ControllableEventSource);
      let respond!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        respond = resolve;
      });
      const fetchMock = vi.fn().mockReturnValue(pending);
      vi.stubGlobal("fetch", fetchMock);
      connectBareViewer();
      let source = ControllableEventSource.instances[0];
      await act(async () => {
        source?.onopen?.(new Event("open"));
        source?.dispatchEvent(
          new MessageEvent("sentry.local.retention", {
            data: '{"maxEnvelopes":500}',
          }),
        );
      });
      fireEvent.click(await screen.findByRole("button", { name: "Settings" }));
      fireEvent.change(screen.getByLabelText("Envelope limit"), {
        target: { value: "1" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Apply envelope limit" }),
      );
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      if (switchReceiver) {
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
        fireEvent.click(
          screen.getByRole("button", { name: "Switch receiver" }),
        );
        fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
          target: { value: "http://127.0.0.1:8970/stream" },
        });
        fireEvent.click(screen.getByRole("button", { name: "Connect" }));
        source = await openLatestReceiver();
      }
      await act(async () => {
        source?.onopen?.(new Event("open"));
        source?.dispatchEvent(
          new MessageEvent("sentry.local.retention", {
            data: '{"maxEnvelopes":1000}',
          }),
        );
        respond(new Response('{"maxEnvelopes":1}', { status: 200 }));
        await pending;
      });
      if (switchReceiver)
        fireEvent.click(
          await screen.findByRole("button", { name: "Settings" }),
        );
      await waitFor(() =>
        expect(
          screen.getByLabelText<HTMLInputElement>("Envelope limit").value,
        ).toBe("1000"),
      );
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      await act(async () => {
        for (const id of ["one", "two"])
          source?.dispatchEvent(
            new MessageEvent(SENTRY_CONTENT_TYPE, {
              data: JSON.stringify([
                {},
                [[{ type: "event" }, { message: id }]],
              ]),
              lastEventId: id,
            }),
          );
      });
      expect(
        screen.getAllByRole("button", { name: /^View event:/ }),
      ).toHaveLength(2);
    },
  );

  test.each(["close success", "close error", "clear error"])(
    "ignores stale %s after switching away and back to the same receiver",
    async (action) => {
      ControllableEventSource.instances = [];
      vi.stubGlobal("EventSource", ControllableEventSource);
      let respond!: (response: Response) => void;
      const pending = new Promise<Response>((resolve) => {
        respond = resolve;
      });
      const fetchMock = vi.fn().mockReturnValue(pending);
      vi.stubGlobal("fetch", fetchMock);
      connectBareViewer();
      await act(async () =>
        ControllableEventSource.instances[0]?.onopen?.(new Event("open")),
      );
      async function connect(url: string) {
        fireEvent.click(
          screen.getAllByRole("button", { name: /^Switch receiver/ })[0]!,
        );
        fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
          target: { value: url },
        });
        fireEvent.click(screen.getByRole("button", { name: "Connect" }));
        return await openLatestReceiver();
      }
      const firstUrl = "http://127.0.0.1:8969/stream/first?cap=read";
      const first = await connect(firstUrl);
      await act(async () =>
        first.dispatchEvent(
          new MessageEvent(SENTRY_CONTENT_TYPE, {
            data: JSON.stringify([
              {},
              [[{ type: "event" }, { message: "old event" }]],
            ]),
            lastEventId: "old-event",
          }),
        ),
      );
      if (action === "clear error") confirmDeleteCapturedEvents();
      else fireEvent.click(captureAction("Stop capture"));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await connect("http://127.0.0.1:8970/stream");
      const current = await connect(firstUrl);
      await act(async () => {
        respond(
          new Response(null, {
            status: action === "close success" ? 204 : 403,
          }),
        );
        await pending;
      });
      expect(current.closed).toBe(false);
      expect(
        screen.queryByText("Could not stop this capture. Try again."),
      ).toBeNull();
      expect(
        screen.queryByText(
          "This view is empty, but the receiver could not delete its captured events.",
        ),
      ).toBeNull();
      await act(async () =>
        current.dispatchEvent(
          new MessageEvent(SENTRY_CONTENT_TYPE, {
            data: JSON.stringify([
              {},
              [[{ type: "event" }, { message: "new event" }]],
            ]),
            lastEventId: "new-event",
          }),
        ),
      );
      expect(
        await screen.findByRole("button", { name: /^View event:/ }),
      ).not.toBeNull();
      expect(
        screen.queryByRole("heading", { name: "Capture a local session" }),
      ).toBeNull();
    },
  );

  test("closing a session preserves final envelopes when HTTP completes before the stream", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
    );
    renderBareViewer(
      "/#stream=" +
        encodeURIComponent("http://127.0.0.1:8969/stream/closing-run?cap=read"),
    );
    const liveSource = ControllableEventSource.instances[0]!;
    await act(async () => liveSource.onopen?.(new Event("open")));
    fireEvent.click(captureAction("Stop capture"));
    await screen.findByText("Saved capture", { exact: true });
    // The close response can overtake SSE delivery. The current feed must still
    // consume the final archive before its terminal lifecycle notification.
    // The archive replay opens in an effect that can run after the header shows.
    const finalSource = await waitFor(() => {
      const source = ControllableEventSource.instances.at(-1)!;
      expect(source).not.toBe(liveSource);
      return source;
    });
    await act(async () => {
      finalSource.onopen?.(new Event("open"));
      finalSource.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([
            {},
            [[{ type: "event" }, { message: "final accepted event" }]],
          ]),
          lastEventId: "final-envelope",
        }),
      );
      finalSource.dispatchEvent(
        new MessageEvent("sentry.local.session", {
          data: '{"state":"retained"}',
        }),
      );
    });
    expect(await screen.findAllByText("final accepted event")).not.toHaveLength(
      0,
    );
    expect(finalSource.closed).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test.each([204, 403])(
    "handles scoped reset HTTP %s and closes a telemetry session",
    async (resetStatus) => {
      ControllableEventSource.instances = [];
      vi.stubGlobal("EventSource", ControllableEventSource);
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: resetStatus }))
        .mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);
      connectBareViewer();

      const initialSource = ControllableEventSource.instances[0];
      expect(initialSource).toBeDefined();
      await act(async () => initialSource?.onopen?.(new Event("open")));
      fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));

      const streamUrl =
        "http://127.0.0.1:8969/stream/session-1?cap=read-capability";
      fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
        target: { value: streamUrl },
      });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));

      const scopedSource = await openLatestReceiver();
      await act(async () => {
        scopedSource.dispatchEvent(
          new MessageEvent(SENTRY_CONTENT_TYPE, {
            data: JSON.stringify([{}, []]),
            lastEventId: "scoped-envelope",
          }),
        );
      });

      const clearButton = captureAction("Delete captured events");
      await waitFor(() => expect(clearButton.disabled).toBe(false));
      fireEvent.click(clearButton);
      fireEvent.click(
        screen.getByRole("button", {
          name: "Delete captured events",
        }),
      );
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
        "http://127.0.0.1:8969/stream/session-1/ui/reset?cap=read-capability",
      );
      expect(fetchMock.mock.calls[0]?.[1]).toEqual(
        expect.objectContaining({
          method: "POST",
          signal: expect.any(AbortSignal),
        }),
      );
      if (resetStatus !== 204) {
        await screen.findByText(
          "This view is empty, but the receiver could not delete its captured events.",
        );
      }

      fireEvent.click(captureAction("Stop capture"));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
        "http://127.0.0.1:8969/stream/session-1/ui/close?cap=read-capability",
      );
      expect(fetchMock.mock.calls[1]?.[1]).toEqual(
        expect.objectContaining({
          method: "POST",
          signal: expect.any(AbortSignal),
        }),
      );
      await waitFor(() => expect(scopedSource.closed).toBe(true));
      await screen.findByText("Saved capture", { exact: true });
      expect(
        screen.queryByText(
          "Telemetry session closed. Retained events remain available for three hours.",
        ),
      ).toBeNull();
      expect(screen.getByLabelText("Workspace navigation")).not.toBeNull();
      expect(screen.queryByLabelText("Receiver endpoint")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Reload capture" }),
      ).not.toBeNull();
      fireEvent.click(captureAction("Disconnect viewer"));
      await screen.findByRole("heading", { name: "Capture a local session" });
      expect(screen.getByLabelText("Receiver endpoint")).not.toBeNull();
      await waitFor(() =>
        expect(
          screen.queryAllByLabelText("Connected to local receiver"),
        ).toHaveLength(0),
      );
    },
  );

  test("keeps retained raw envelopes accessible after the receiver fails", async () => {
    ControllableEventSource.instances = [];
    vi.stubGlobal("EventSource", ControllableEventSource);
    connectBareViewer();

    const source = ControllableEventSource.instances[0];
    expect(source).toBeDefined();
    await act(async () => source?.onopen?.(new Event("open")));
    await screen.findByText("Connected to local receiver");

    await act(async () => {
      source?.dispatchEvent(
        new MessageEvent(SENTRY_CONTENT_TYPE, {
          data: JSON.stringify([{}, []]),
          lastEventId: "raw-envelope-before-failure",
        }),
      );
    });
    fireEvent.click(viewButton("Open envelopes view"));
    fireEvent.click(await screen.findByLabelText(/^View envelope:/));

    await act(async () => source?.onerror?.(new Event("error")));

    expect(screen.getByLabelText("Workspace navigation")).not.toBeNull();
    expect(
      screen.getByRole("heading", { name: "Raw envelope" }),
    ).not.toBeNull();
    expect(screen.queryByLabelText("Receiver endpoint")).toBeNull();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Filter Envelopes" }),
      {
        target: { value: "unmatched-envelope" },
      },
    );
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("q")).toBe(
        "unmatched-envelope",
      ),
    );
    expect(screen.getByTestId("event-list").textContent).toContain(
      "No matching envelopes",
    );
  });

  test.each(["failed", "closed"])(
    "keeps retained search usable after the receiver is %s",
    async (state) => {
      ControllableEventSource.instances = [];
      vi.stubGlobal("EventSource", ControllableEventSource);
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
      );
      connectBareViewer();
      await act(async () =>
        ControllableEventSource.instances[0]?.onopen?.(new Event("open")),
      );
      fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));
      fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
        target: {
          value: "http://127.0.0.1:8969/stream/retained?cap=read",
        },
      });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      const source = await openLatestReceiver();
      await act(async () => {
        for (const transaction of ["GET /alpha", "GET /beta"]) {
          source.dispatchEvent(
            new MessageEvent(SENTRY_CONTENT_TYPE, {
              data: JSON.stringify([
                {},
                [[{ type: "transaction" }, { transaction }]],
              ]),
              lastEventId: transaction,
            }),
          );
        }
      });
      await waitFor(() =>
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(2),
      );
      fireEvent.change(
        screen.getByRole("searchbox", { name: "Filter Events" }),
        {
          target: { value: "alpha" },
        },
      );
      await waitFor(() =>
        expect(new URLSearchParams(window.location.search).get("q")).toBe(
          "alpha",
        ),
      );
      if (state === "closed") {
        fireEvent.click(captureAction("Stop capture"));
        await waitFor(() => expect(source.closed).toBe(true));
        await screen.findByText("Saved capture", { exact: true });
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(1);
        // A saved capture keeps Stop in place, marked unavailable.
        expect(
          screen
            .getByRole("button", { name: "Stop capture" })
            .getAttribute("aria-disabled"),
        ).toBe("true");
        fireEvent.click(
          screen.getByRole("button", {
            name: "Reload capture",
          }),
        );
        const replay = await openLatestReceiver();
        await act(async () => replay.onerror?.(new Event("error")));
        expect(screen.getByRole("alert").textContent).toContain(
          "Could not connect to this receiver",
        );
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(1);
      } else {
        await act(async () => source.onerror?.(new Event("error")));
      }
      fireEvent.change(
        screen.getByRole("searchbox", { name: "Filter Events" }),
        {
          target: { value: "" },
        },
      );
      await waitFor(() => {
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(2);
        expect(new URLSearchParams(window.location.search).get("q")).toBeNull();
      });
    },
  );

  test("distinguishes empty trace searches from a receiver with no traces", async () => {
    const { server, port } = await startReceiver();
    try {
      await sendEnvelope(port, "GET /alpha", { traceId: "trace-alpha" });
      renderViewer(port, "/traces?q=missing");
      await screen.findByText("Connected to local receiver");
      await screen.findByRole("heading", { name: "No matching traces" });
      expect(screen.queryByText("No traces captured")).toBeNull();
      expect(
        screen.getByText(
          "Adjust the filter or clear it to see all traces in this capture.",
        ),
      ).not.toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("distinguishes request types in Errors and keeps envelopes quiet", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /broken", {
        type: "event",
        level: "error",
      });
      await screen.findByLabelText(/^View event:/);

      fireEvent.click(screen.getByRole("button", { name: "Open errors view" }));
      expect(
        screen.getByLabelText(/^View event:/).querySelector(".text-destructive")
          ?.textContent,
      ).toBe("Event");

      fireEvent.click(viewButton("Open envelopes view"));
      expect(
        screen.getByLabelText(/^View envelope:/).textContent,
      ).not.toContain("envelope");
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("marks an error entry in the mixed event feed", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /broken", {
        type: "event",
        level: "error",
      });

      expect(
        (await screen.findByLabelText(/^View event:/)).querySelector(
          ".text-destructive",
        )?.textContent,
      ).toBe("Event");
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("selects an event from the active workspace instead of retaining a live event", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /healthy");
      await sendEnvelope(port, "GET /broken", {
        type: "event",
        level: "error",
      });

      await screen.findByLabelText(/^View event:/);
      fireEvent.click(screen.getByRole("button", { name: "Open errors view" }));

      expect(screen.getByTestId("event-detail").textContent).toContain(
        "/broken",
      );
      expect(screen.getByTestId("event-detail").textContent).not.toContain(
        "/healthy",
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("session search does not filter the workspace until explicitly requested", async () => {
    const { server, port } = await startReceiver();
    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /customers/42");
      await sendEnvelope(port, "POST /orders");
      await waitFor(() =>
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(2),
      );
      fireEvent.click(
        screen.getAllByRole("button", { name: "Search this session" })[0]!,
      );
      fireEvent.change(screen.getByPlaceholderText("Search events and views"), {
        target: { value: "customers" },
      });
      expect(screen.getByTestId("event-list").textContent).toContain("/orders");
      expect(new URLSearchParams(window.location.search).get("q")).toBeNull();
      fireEvent.click(
        screen.getByRole("option", { name: /Filter Events for “customers”/ }),
      );
      await waitFor(() =>
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(1),
      );
      expect(new URLSearchParams(window.location.search).get("q")).toBe(
        "customers",
      );
      fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
      await waitFor(() =>
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(2),
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("keeps event detail within the active search filter", async () => {
    const { server, port } = await startReceiver();
    try {
      await sendEnvelope(port, "GET /unmatched-first");
      await sendEnvelope(port, "GET /matching-second");
      renderViewer(port, "/?q=matching-second");
      await screen.findByText("Connected to local receiver");
      await screen.findByLabelText(/^View transaction:/);
      await waitFor(() => {
        expect(screen.getByTestId("event-detail").textContent).toContain(
          "/matching-second",
        );
        expect(screen.getByTestId("event-detail").textContent).not.toContain(
          "/unmatched-first",
        );
      });
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("clearing events also clears the global search for subsequent events", async () => {
    const { server, port } = await startReceiver();
    try {
      await sendEnvelope(port, "GET /old-search");
      renderViewer(port, "/?q=old-search");
      await screen.findByText("Connected to local receiver");
      await screen.findByLabelText(/^View transaction:/);
      fireEvent.click(captureAction("Clear view"));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 500));
      });
      expect(new URLSearchParams(window.location.search).get("q")).toBeNull();
      await sendEnvelope(port, "GET /new-event");
      await screen.findByLabelText(/^View transaction:/);
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "/new-event",
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("span drill-down within Traces preserves its active view filter", async () => {
    const { server, port } = await startReceiver();
    try {
      await sendEnvelope(port, "GET /alpha", {
        traceId: "trace-alpha",
        spanId: "root-alpha",
        startTimestamp: 1_699_999_999,
        spans: [
          {
            span_id: "child-alpha",
            parent_span_id: "root-alpha",
            op: "db.query",
            description: "SELECT alpha",
            start_timestamp: 1_699_999_999.1,
            timestamp: 1_699_999_999.2,
          },
        ],
      });
      await sendEnvelope(port, "GET /beta", { traceId: "trace-beta" });
      renderViewer(port, "/traces?q=alpha");
      const span = await screen.findByRole("button", {
        name: "Inspect span SELECT alpha",
      });
      fireEvent.click(span);
      await screen.findByRole("button", { name: "Back to trace" });
      expect(new URLSearchParams(window.location.search).get("q")).toBe(
        "alpha",
      );
      expect(new URLSearchParams(window.location.search).get("span")).toBe(
        "child-alpha",
      );
      expect(
        screen.queryByRole("button", { name: "View trace GET /beta" }),
      ).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Back to trace" }));
      await screen.findByRole("button", { name: "Inspect span SELECT alpha" });
      expect(new URLSearchParams(window.location.search).get("q")).toBe(
        "alpha",
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("filters trace groups with global search while retaining their full waterfall", async () => {
    const { server, port } = await startReceiver();
    try {
      await sendEnvelope(port, "GET /alpha", { traceId: "trace-alpha" });
      await sendEnvelope(port, "GET /beta", {
        traceId: "trace-beta",
        spanId: "beta-span",
      });
      await sendEnvelope(port, "GET /related", {
        traceId: "trace-beta",
        spanId: "related-span",
      });
      renderViewer(port, "/traces?q=beta");
      await screen.findByText("Connected to local receiver");
      await screen.findByRole("button", { name: "View trace GET /beta" });
      expect(
        screen.queryByRole("button", { name: "View trace GET /alpha" }),
      ).toBeNull();
      expect(screen.getByLabelText("Trace waterfall").textContent).toContain(
        "/related",
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("switching receivers isolates telemetry and selection from the previous stream", async () => {
    const first = await startReceiver();
    const second = await startReceiver();
    try {
      await sendEnvelope(first.port, "GET /session-a");
      await sendEnvelope(second.port, "GET /session-b");
      renderViewer(first.port);
      await screen.findByText("Connected to local receiver");
      await screen.findByLabelText(/^View transaction:/);
      fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      await screen.findByText("Connected to local receiver");
      expect(screen.getByTestId("event-list").textContent).toContain(
        "/session-a",
      );
      expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Switch receiver" }));
      fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
        target: { value: `http://127.0.0.1:${second.port}/stream` },
      });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      await waitFor(() => {
        expect(screen.getByTestId("event-list").textContent).toContain(
          "/session-b",
        );
        expect(screen.getByTestId("event-list").textContent).not.toContain(
          "/session-a",
        );
      });
      expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(1);
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "/session-b",
      );
    } finally {
      cleanup();
      await stopReceiver(first.server);
      await stopReceiver(second.server);
    }
  });

  test("hydrates a shareable Explorer route and selected event from the URL", async () => {
    const { server, port } = await startReceiver();

    try {
      await sendEnvelope(port, "GET /other-error", {
        level: "error",
        type: "event",
      });
      await sendEnvelope(port, "GET /shared-error", {
        level: "error",
        type: "event",
      });

      renderViewer(port, "/errors");
      await screen.findByText("Connected to local receiver");
      await waitFor(() => {
        expect(screen.getAllByLabelText(/^View event:/)).toHaveLength(2);
      });
      fireEvent.click(screen.getAllByLabelText(/^View event:/)[1]!);
      const sharedEventId = await waitFor(() => {
        const eventId = new URLSearchParams(window.location.search).get(
          "event",
        );
        expect(eventId).not.toBeNull();
        return eventId!;
      });

      cleanup();
      renderViewer(port, `/errors?event=${encodeURIComponent(sharedEventId)}`);
      await screen.findByText("Connected to local receiver");
      await waitFor(() => {
        expect(screen.getAllByLabelText(/^View event:/)).toHaveLength(2);
      });
      expect(
        screen
          .getByRole("button", { name: "Open errors view" })
          .getAttribute("aria-current"),
      ).toBe("page");
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "/shared-error",
      );
      expect(screen.getByTestId("event-detail").textContent).not.toContain(
        "/other-error",
      );
      expect(new URLSearchParams(window.location.search).get("event")).toBe(
        sharedEventId,
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("restores the prior selected event when browser history goes back", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /first");
      await sendEnvelope(port, "GET /second");

      await waitFor(() => {
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(2);
      });
      const events = screen.getAllByLabelText(/^View transaction:/);
      const selectedEvent = () =>
        new URLSearchParams(window.location.search).get("event");
      fireEvent.click(events[0]!);
      const firstEventId = await waitFor(() => {
        expect(selectedEvent()).not.toBeNull();
        return selectedEvent();
      });
      fireEvent.click(events[1]!);
      const selectedEventId = await waitFor(() => {
        const eventId = selectedEvent();
        expect(eventId).not.toBe(firstEventId);
        return eventId!;
      });
      expect(new URLSearchParams(window.location.search).get("event")).toBe(
        selectedEventId,
      );
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "/second",
      );

      await act(async () => {
        window.history.back();
      });
      await waitFor(() => {
        expect(screen.getByTestId("event-detail").textContent).toContain(
          "/first",
        );
      });
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("opens a global command result in its shareable Explorer view", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /healthy");
      await sendEnvelope(port, "GET /broken", {
        type: "event",
        level: "error",
      });
      await screen.findByLabelText(/^View event:/);

      fireEvent.click(
        screen.getAllByRole("button", { name: "Search this session" })[0]!,
      );
      fireEvent.change(screen.getByPlaceholderText("Search events and views"), {
        target: { value: "broken" },
      });
      fireEvent.click(screen.getByRole("option", { name: /GET \/broken/i }));

      await waitFor(() => {
        expect(window.location.pathname).toBe("/errors");
        expect(
          new URLSearchParams(window.location.search).get("event"),
        ).not.toBeNull();
      });
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "/broken",
      );

      // Look the button up once. A role query walks the whole page, and running
      // it on every poll leaves slow machines no time to render the Back.
      const eventsView = screen.getByRole("button", {
        name: "Open events view",
      });
      expect(eventsView.getAttribute("aria-current")).toBeNull();
      await act(async () => {
        window.history.back();
      });
      await waitFor(() => {
        expect(eventsView.getAttribute("aria-current")).toBe("page");
      });
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test.each(["logger", "severity"])(
    "command navigation reveals an explicit log excluded by its %s facet",
    async (facet) => {
      const { server, port } = await startReceiver();
      try {
        await sendLog(port, "Selected log A", "logger-a");
        await sendLog(port, "Destination log B", "logger-b", "warning");
        renderViewer(port, "/logs");
        await screen.findByText("Connected to local receiver");
        await waitFor(() =>
          expect(screen.getAllByLabelText(/^View log:/)).toHaveLength(2),
        );
        fireEvent.click(screen.getByRole("button", { name: "Filters" }));
        fireEvent.click(
          screen.getByRole("checkbox", {
            name: facet === "logger" ? "logger-a" : "info",
          }),
        );
        fireEvent.click(screen.getByRole("button", { name: "Filters (1)" }));
        expect(screen.getAllByLabelText(/^View log:/)).toHaveLength(1);
        fireEvent.click(
          screen.getAllByRole("button", { name: "Search this session" })[0]!,
        );
        fireEvent.change(
          screen.getByPlaceholderText("Search events and views"),
          { target: { value: "Destination log B" } },
        );
        fireEvent.click(
          screen.getByRole("option", { name: /^Destination log B/ }),
        );
        await waitFor(() =>
          expect(screen.getByTestId("event-detail").textContent).toContain(
            "Destination log B",
          ),
        );
        expect(
          screen.queryByRole("button", { name: "Clear 1 filter" }),
        ).toBeNull();
        expect(
          new URLSearchParams(window.location.search).get("event"),
        ).not.toBeNull();
      } finally {
        cleanup();
        await stopReceiver(server);
      }
    },
  );

  test("new log badges and actions honor active logger and severity facets", async () => {
    const { server, port } = await startReceiver();
    try {
      await sendLog(port, "Selected log", "logger-a");
      renderViewer(port, "/logs");
      await screen.findByText("Connected to local receiver");
      fireEvent.click(await screen.findByLabelText(/^View log:/));
      fireEvent.click(screen.getByRole("button", { name: "Filters" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "logger-a" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "info" }));
      fireEvent.click(screen.getByRole("button", { name: "Filters (2)" }));
      await sendLog(port, "Visible new log", "logger-a");
      await sendLog(port, "Hidden logger log", "logger-b");
      await sendLog(port, "Hidden severity log", "logger-a", "warning");
      await screen.findByRole("button", { name: "View 1 new log" });
      // Wait for the final arrival too: its severity becomes a filter option.
      fireEvent.click(screen.getByRole("button", { name: "Filters (2)" }));
      await screen.findByRole("checkbox", { name: "warning" });
      fireEvent.click(screen.getByRole("button", { name: "Filters (2)" }));
      fireEvent.click(screen.getByRole("button", { name: "View 1 new log" }));
      await waitFor(() =>
        expect(screen.getByTestId("event-detail").textContent).toContain(
          "Visible new log",
        ),
      );
      expect(
        screen.queryByRole("button", { name: /View \d+ new log/ }),
      ).toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("clears the local viewer feed from the sidebar", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /clear-me");
      await screen.findByLabelText(/^View transaction:/);

      fireEvent.click(captureAction("Clear view"));

      expect(screen.queryByLabelText(/^View transaction:/)).toBeNull();
      expect(screen.getByText("No events displayed")).not.toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("summarizes related retained events in the trace waterfall", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /trace/first", { traceId: "shared-trace" });
      await sendEnvelope(port, "GET /trace/second", {
        traceId: "shared-trace",
      });

      await waitFor(() => {
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(2);
      });

      const traceRelationship =
        await screen.findByLabelText("Trace relationship");
      expect(traceRelationship.textContent).toContain("2 captured items");
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("offers new events without interrupting the selected detail", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /selected");
      fireEvent.click(await screen.findByLabelText(/^View transaction:/));
      await sendEnvelope(port, "GET /new");

      await waitFor(() => {
        expect(screen.getAllByLabelText(/^View transaction:/)).toHaveLength(2);
      });

      expect(screen.getByTestId("event-detail").textContent).toContain(
        "GET /selected",
      );
      const newEvents = screen.getByRole("button", {
        name: "View 1 new event",
      });
      fireEvent.click(newEvents);

      expect(screen.getByTestId("event-detail").textContent).toContain(
        "GET /new",
      );
      expect(
        screen.queryByRole("button", { name: "View 1 new event" }),
      ).toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("opens the newest useful event instead of the SDK session", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "session", { type: "session" });
      await screen.findByRole("heading", { name: "Select an event" });
      expect(screen.queryByTestId("event-detail")).toBeNull();

      await sendEnvelope(port, "GET /request");
      await waitFor(() => {
        expect(screen.getByTestId("event-detail").textContent).toContain(
          "GET /request",
        );
      });

      // The first error outranks the request; later errors do not move it.
      await sendEnvelope(port, "POST /first-error", {
        type: "event",
        level: "error",
      });
      await waitFor(() => {
        expect(screen.getByTestId("event-detail").textContent).toContain(
          "POST /first-error",
        );
      });
      await sendEnvelope(port, "POST /second-error", {
        type: "event",
        level: "error",
      });
      await screen.findByLabelText("View event: POST /second-error");
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "POST /first-error",
      );

      fireEvent.click(screen.getByLabelText(/^View transaction:/));
      await sendEnvelope(port, "POST /third-error", {
        type: "event",
        level: "error",
      });
      await screen.findByLabelText("View event: POST /third-error");
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "GET /request",
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("using the detail of the default pick keeps it open", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /request");
      await waitFor(() => {
        expect(screen.getByTestId("event-detail").textContent).toContain(
          "GET /request",
        );
      });

      const json = screen.getByRole("tab", { name: "JSON" });
      fireEvent.pointerDown(json);
      fireEvent.click(json);
      await sendEnvelope(port, "POST /error", {
        type: "event",
        level: "error",
      });
      await screen.findByLabelText("View event: POST /error");

      expect(screen.getByTestId("event-detail").textContent).toContain(
        "GET /request",
      );
      expect(screen.getByTestId("highlighted-json")).not.toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("the default pick does not go stale outside Events", async () => {
    const { server, port } = await startReceiver();
    const detail = () => screen.getByTestId("event-detail").textContent;

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "POST /first", {
        type: "event",
        level: "error",
      });
      await waitFor(() => expect(detail()).toContain("POST /first"));

      fireEvent.click(screen.getByRole("button", { name: "Open errors view" }));
      await screen.findByRole("heading", { name: "Errors" });
      await sendEnvelope(port, "POST /second", {
        type: "event",
        level: "error",
      });
      await screen.findByLabelText("View event: POST /second");
      fireEvent.click(screen.getByRole("button", { name: "Open events view" }));
      await waitFor(() => expect(detail()).toContain("POST /second"));

      // Back from a clicked event opens the newest error, not an older pick.
      await sendEnvelope(port, "POST /third", {
        type: "event",
        level: "error",
      });
      await screen.findByLabelText("View event: POST /third");
      expect(detail()).toContain("POST /second");
      fireEvent.click(screen.getByLabelText("View event: POST /first"));
      await waitFor(() => expect(detail()).toContain("POST /first"));
      // nuqs writes the URL at most every 50ms, so the click's history entry
      // can land after Back unless we wait for it.
      await waitFor(() => {
        expect(
          new URLSearchParams(window.location.search).get("event"),
        ).not.toBeNull();
      });
      await act(async () => {
        window.history.back();
      });
      await waitFor(() => expect(detail()).toContain("POST /third"));
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("opens the newest retained error when the viewer connects", async () => {
    const { server, port } = await startReceiver();

    try {
      await sendEnvelope(port, "session", { type: "session" });
      await sendEnvelope(port, "POST /older-error", {
        type: "event",
        level: "error",
      });
      await sendEnvelope(port, "GET /request");
      await sendEnvelope(port, "POST /newest-error", {
        type: "event",
        level: "error",
      });
      renderViewer(port);

      await waitFor(() => {
        expect(screen.getByTestId("event-detail").textContent).toContain(
          "POST /newest-error",
        );
      });
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("keeps the event overview to non-repeated diagnostic details", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /summary", {
        operation: "http.server",
        startTimestamp: 1_699_999_999.99383,
        statusCode: 201,
        traceId: "summary-trace",
      });

      const details = await screen.findByLabelText("Request summary");
      expect(details.textContent).toContain("201");
      expect(details.textContent).toContain("6.17ms");
      expect(details.textContent).toContain("Method");
      expect(details.textContent).not.toContain("Route");
      expect(details.textContent).not.toContain("Trace ID");
      expect(details.textContent).not.toContain("Operation");
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "GET /summary",
      );
      expect(screen.getByTestId("event-detail").textContent).toContain(
        "http.server",
      );

      fireEvent.click(screen.getByRole("button", { name: "Copy Status" }));
      expect(
        screen.getByRole("status", { name: "Status copied" }),
      ).not.toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("styles failing spans using their own telemetry", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /waterfall", {
        level: "error",
        statusCode: 500,
        operation: "http.server",
        spanId: "root-span",
        traceId: "waterfall-trace",
        startTimestamp: 1_699_999_999.988,
        spans: [
          {
            span_id: "db-span",
            parent_span_id: "root-span",
            op: "db.query",
            description: "SELECT * FROM orders",
            start_timestamp: 1_699_999_999.99,
            timestamp: 1_699_999_999.994,
          },
          {
            span_id: "http-span",
            parent_span_id: "root-span",
            op: "http.client",
            data: { "http.response.status_code": 503 },
            description: "GET https://inventory.test/items/42",
            start_timestamp: 1_699_999_999.995,
            timestamp: 1_699_999_999.998,
          },
        ],
      });

      expect(
        await screen.findByRole("region", { name: "Trace waterfall" }),
      ).not.toBeNull();
      expect(screen.getByRole("columnheader", { name: "Span" })).not.toBeNull();
      expect(
        screen.getByRole("columnheader", { name: "Timeline from 0ms to 12ms" }),
      ).not.toBeNull();
      expect(
        screen.getByRole("columnheader", { name: "Duration" }),
      ).not.toBeNull();
      expect(screen.getByLabelText("Trace relationship").textContent).toContain(
        "1 captured item",
      );
      expect(screen.queryByLabelText("Trace summary")).toBeNull();
      expect(screen.getByText("db.query")).not.toBeNull();
      expect(screen.getByText("http.client")).not.toBeNull();
      expect(
        screen.getByRole("cell", { name: "Duration 4.00ms" }),
      ).not.toBeNull();
      expect(screen.getByTestId("waterfall-bar-root-span").className).toContain(
        "bg-red-500",
      );
      expect(
        screen.getByTestId("waterfall-bar-db-span").className,
      ).not.toContain("bg-red-500");
      expect(screen.getByTestId("waterfall-bar-http-span").className).toContain(
        "bg-red-500",
      );
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("groups trace records into one trace investigation", async () => {
    wideWindow = true;
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /trace-parent", {
        operation: "http.server",
        spanId: "parent-span",
        traceId: "grouped-trace",
      });
      await sendEnvelope(port, "GET /trace-child", {
        operation: "db.query",
        spanId: "child-span",
        traceId: "grouped-trace",
      });

      fireEvent.click(screen.getByRole("button", { name: "Open traces view" }));

      expect(
        (await screen.findAllByRole("heading", { name: "Traces" })).length,
      ).toBeGreaterThan(0);
      expect(screen.getByText("1 trace")).not.toBeNull();
      const traceList = screen.getByLabelText("Trace list");
      expect(
        screen.getByRole("separator", { name: "Resize Trace list" }),
      ).not.toBeNull();
      expect(traceList.className).toContain("bg-muted/30");

      const traceRow = screen.getByRole("button", {
        name: "View trace GET /trace-parent",
      });
      expect(traceRow.className).toContain("px-2");
      expect(traceRow.className).toContain("py-2");
      expect(traceRow.className).not.toContain("rounded-md");

      const waterfall = screen.getByRole("region", { name: "Trace waterfall" });
      expect(waterfall.parentElement?.className).not.toContain("p-4");
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("uses the active Explorer view label and gives empty views a useful explanation", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /broken", {
        type: "event",
        level: "error",
      });

      fireEvent.click(screen.getByRole("button", { name: "Open errors view" }));
      expect(
        await screen.findByRole("heading", { name: "Errors" }),
      ).not.toBeNull();
      expect(screen.getByText("1 error")).not.toBeNull();

      fireEvent.click(viewButton("Open feedback view"));
      expect(
        await screen.findByRole("heading", { name: "No feedback captured" }),
      ).not.toBeNull();
      expect(
        screen.getByText(
          "Submit user feedback through a supported SDK to this receiver.",
        ),
      ).not.toBeNull();
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("moves between detail tabs with arrow keys", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);
      await screen.findByText("Connected to local receiver");
      await sendEnvelope(port, "GET /tabs");

      const overview = await screen.findByRole("tab", { name: "Overview" });
      fireEvent.keyDown(overview, { key: "ArrowRight" });

      expect(
        screen.getByRole("tab", { name: "JSON" }).getAttribute("aria-selected"),
      ).toBe("true");
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });

  test("reserves space for the CLI logo", async () => {
    const { server, port } = await startReceiver();

    try {
      renderViewer(port);

      const logo = await screen.findByAltText("Sentry CLI");
      expect(logo.getAttribute("width")).toBe("117");
      expect(logo.getAttribute("height")).toBe("20");
    } finally {
      cleanup();
      await stopReceiver(server);
    }
  });
});
