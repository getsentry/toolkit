import { SessionSwitcher } from "./components/session-switcher.tsx";
// @vitest-environment-options {"url":"https://local.sentry.dev"}
import { createServer } from "node:net";
import { EventSource as NodeEventSource } from "eventsource";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { NuqsAdapter } from "nuqs/adapters/react";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { BrowserRouter } from "react-router";
import { ThemeProvider } from "./components/theme-provider.tsx";
import { LocalWorkspaceRoute } from "./routes/local-workspace-route.tsx";
import { createLocalControlPlane } from "../../../packages/cli/src/commands/local/control-plane.ts";
import { createLocalRetentionBuffer } from "../../../packages/cli/src/commands/local/retention-buffer.ts";
import {
  buildApp,
  tryListen,
} from "../../../packages/cli/src/commands/local/server.ts";
import {
  createLocalSessionStore,
  SESSION_RETENTION_MS,
} from "../../../packages/cli/src/commands/local/session-store.ts";
import { getLocalUiConnectionUrl } from "../../../packages/cli/src/commands/local/ui.ts";
import App from "./App.tsx";

const headers = { Authorization: "Bearer session-switcher-test" };
async function startDaemon(now = Date.now, preferredPort = 0) {
  const reservation = createServer();
  await new Promise<void>((r) =>
    reservation.listen(preferredPort, "127.0.0.1", r),
  );
  const address = reservation.address();
  if (!address || typeof address === "string")
    throw new Error("Expected TCP address");
  const port = address.port;
  await new Promise<void>((r) => reservation.close(() => r()));
  const plane = createLocalControlPlane({
    controlToken: "session-switcher-test",
    host: "127.0.0.1",
    port,
    sessionStore: createLocalSessionStore({ now }),
  });
  const { server } = await tryListen(plane.app, port, "127.0.0.1");
  const create = async (label: string, maxEnvelopes = 500) => {
    const response = await fetch(
      `http://127.0.0.1:${port}/_local/v1/sessions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          label,
          cwd: `/projects/${label}`,
          maxEnvelopes,
        }),
      },
    );
    const session = (await response.json()) as {
      id: string;
      streamUrl: string;
      ingestUrl: string;
    };
    // The picker reads the session list from the daemon's /stream.
    return {
      ...session,
      directoryUrl: new URL("/stream", session.streamUrl).href,
    };
  };
  const ingest = async (
    session: { ingestUrl: string },
    transaction: string,
  ) => {
    expect(
      (
        await fetch(session.ingestUrl, {
          method: "POST",
          headers: { "Content-Type": "application/x-sentry-envelope" },
          body: `${JSON.stringify({ event_id: crypto.randomUUID() })}\n{"type":"transaction"}\n${JSON.stringify({ transaction })}\n`,
        })
      ).status,
    ).toBe(200);
  };
  return {
    port,
    plane,
    create,
    ingest,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        if (!server.listening) {
          resolve();
          return;
        }
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
function renderSession(
  session: { streamUrl: string; directoryUrl?: string },
  fromQuery = false,
) {
  window.history.replaceState(
    null,
    "",
    fromQuery
      ? `/?${new URLSearchParams({ url: session.streamUrl })}`
      : `/#${new URLSearchParams({ stream: session.streamUrl, ...(session.directoryUrl ? { directory: session.directoryUrl } : {}) })}`,
  );
  return renderViewer();
}
function renderViewer() {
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
async function selectSession(label: string) {
  if (!screen.queryByRole("listbox"))
    fireEvent.click(screen.getByRole("combobox", { name: "Session" }));
  fireEvent.click(
    await screen.findByRole("option", { name: new RegExp(`^${label} ·`) }),
  );
}

/** Session refresh lives in the switcher's dropdown footer. */
function refreshSessions() {
  if (!screen.queryByRole("button", { name: "Refresh sessions" })) {
    fireEvent.click(screen.getByRole("combobox", { name: "Session" }));
  }
  fireEvent.click(screen.getByRole("button", { name: "Refresh sessions" }));
}

/** An action that does not apply stays in place, marked unavailable. */
function expectUnavailable(name: string) {
  expect(
    screen.getByRole("button", { name }).getAttribute("aria-disabled"),
  ).toBe("true");
}

function captureAction(name: string): HTMLButtonElement {
  let action = screen.queryByRole("button", { name });
  if (!action) {
    fireEvent.click(
      screen.getAllByRole("button", {
        name: "Capture actions",
      })[0]!,
    );
    action = screen.getByRole("button", { name });
  }
  return action as HTMLButtonElement;
}

beforeEach(() => {
  render(<NuqsTestingAdapter>{null}</NuqsTestingAdapter>).unmount();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("EventSource", NodeEventSource);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    media: "",
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

test("hosted viewer switches live sessions without mixing events and replays retained data", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    const worker = await daemon.create("worker", 1000);
    await daemon.ingest(web, "/web-request");
    await daemon.ingest(worker, "/worker-job");
    expect(window.location.origin).toBe("https://local.sentry.dev");
    renderSession(web);
    await screen.findAllByText("/web-request");
    const picker = await screen.findByRole("combobox", { name: "Session" });
    expect(window.location.hash).toBe("");
    expect(screen.queryByText("/worker-job")).toBeNull();
    await selectSession("worker");
    await screen.findAllByText("/worker-job");
    expect(screen.queryByText("/web-request")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const limit =
      await screen.findByLabelText<HTMLInputElement>("Envelope limit");
    expect(limit.value).toBe("1000");
    fireEvent.change(limit, { target: { value: "2000" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Apply envelope limit" }),
    );
    await waitFor(() =>
      expect(daemon.plane.sessionStore.resolve(worker.id).maxEnvelopes).toBe(
        2000,
      ),
    );
    await waitFor(() => expect(limit.value).toBe("2000"));
    expect(
      daemon.plane.sessionStore.getBuffer(worker.id).read({ all: true }),
    ).toHaveLength(1);
    // The Settings dialog hides the header behind it.
    expect(screen.queryByRole("button", { name: "Stop capture" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await daemon.ingest(web, "/web-after-switch");
    await daemon.ingest(worker, "/worker-after-switch");
    await screen.findAllByText("/worker-after-switch");
    expect(screen.queryByText("/web-after-switch")).toBeNull();
    await selectSession("web");
    await screen.findAllByText("/web-after-switch");
    await screen.findAllByText("/web-request");
    expect(screen.queryByText("/worker-job")).toBeNull();
    const api = await daemon.create("api");
    fireEvent.click(picker);
    await screen.findByRole(
      "option",
      { name: /api.*Capturing/ },
      { timeout: 7000 },
    );
    const search = screen.getByRole("combobox", {
      name: "Search sessions",
    });
    fireEvent.change(search, { target: { value: "api" } });
    await waitFor(() =>
      expect(screen.queryByRole("option", { name: /^worker ·/ })).toBeNull(),
    );
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(picker));
    expect(
      screen.getByRole("combobox", { name: "Session" }).textContent,
    ).toContain("api");
    daemon.plane.sessionStore.close(worker.id);
    refreshSessions();
    await screen.findByRole("option", { name: /worker.*Saved/ });
    fireEvent.keyDown(
      screen.getByRole("combobox", { name: "Search sessions" }),
      { key: "Escape" },
    );
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(picker));
    await selectSession("worker");
    await screen.findAllByText("/worker-job");
    await screen.findAllByText("/worker-after-switch");
    expect(
      daemon.plane.sessionStore.getBuffer(web.id).read({ all: true }),
    ).toHaveLength(2);
    expect(
      daemon.plane.sessionStore.getBuffer(worker.id).read({ all: true }),
    ).toHaveLength(2);
    expect(daemon.plane.sessionStore.resolve(api.id).state).toBe("open");
    cleanup();
    renderSession(worker);
    await screen.findByRole("combobox", { name: "Session" });
    await screen.findAllByText("/worker-job");
  } finally {
    cleanup();
    await daemon.stop();
  }
}, 15_000);

test("a discovery failure keeps the selected feed readable and can be retried", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    await daemon.ingest(web, "/still-readable");
    const realFetch = globalThis.fetch;
    const failDirectory = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation((input, init) =>
        String(input instanceof Request ? input.url : input) ===
        web.directoryUrl
          ? Promise.resolve(new Response(null, { status: 503 }))
          : realFetch(input, init),
      );
    renderSession(web);
    await screen.findAllByText("/still-readable");
    await screen.findByText(/Could not refresh sessions/);
    failDirectory.mockRestore();
    refreshSessions();
    await waitFor(() =>
      expect(screen.getAllByText("/still-readable").length).toBeGreaterThan(0),
    );
    expect(
      daemon.plane.sessionStore.getBuffer(web.id).read({ all: true }),
    ).toHaveLength(1);
  } finally {
    cleanup();
    await daemon.stop();
  }
});

test("a scoped stream alone never enables sibling discovery", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    await daemon.ingest(web, "/scoped-only");
    renderSession({ streamUrl: web.streamUrl });
    await screen.findAllByText("/scoped-only");
    expect(screen.queryByRole("combobox", { name: "Session" })).toBeNull();
  } finally {
    cleanup();
    await daemon.stop();
  }
});

test("hosted viewer offers tab-local Clear view while delete and stop stay unavailable", async () => {
  const daemon = await startDaemon();
  let restoreFetch: (() => void) | undefined;
  try {
    const web = await daemon.create("web");
    await daemon.ingest(web, "/hosted-private-history");
    renderSession({ streamUrl: web.streamUrl });
    await screen.findAllByText("/hosted-private-history");
    expect(window.location.origin).toBe("https://local.sentry.dev");
    const requests = vi.spyOn(globalThis, "fetch");
    restoreFetch = () => requests.mockRestore();
    expectUnavailable("Delete captured events");
    expectUnavailable("Stop capture");
    fireEvent.click(screen.getByRole("button", { name: "Clear view" }));
    await screen.findByRole("heading", { name: "No events displayed" });
    expect(requests).not.toHaveBeenCalled();
    expect(
      daemon.plane.sessionStore.getBuffer(web.id).read({ all: true }),
    ).toHaveLength(1);
    expect(daemon.plane.sessionStore.resolve(web.id).state).toBe("open");
  } finally {
    restoreFetch?.();
    cleanup();
    await daemon.stop();
  }
});

test("expired sessions disappear without clearing already displayed telemetry", async () => {
  let now = 1000;
  const daemon = await startDaemon(() => now);
  try {
    const web = await daemon.create("web");
    await daemon.ingest(web, "/retained-in-viewer");
    renderSession(web);
    await screen.findAllByText("/retained-in-viewer");
    fireEvent.click(screen.getByRole("combobox", { name: "Session" }));
    await screen.findByRole("option", { name: /web.*Capturing/ });
    await selectSession("web");
    daemon.plane.sessionStore.close(web.id);
    now += SESSION_RETENTION_MS;
    // Refresh opens the session list, which then has nothing to show.
    refreshSessions();
    await screen.findByText("No sessions available.");
    expect(screen.getAllByText("/retained-in-viewer").length).toBeGreaterThan(
      0,
    );
  } finally {
    cleanup();
    await daemon.stop();
  }
});

test("pasting a plain receiver discovers active sessions and waits for newly started runs", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    const worker = await daemon.create("worker");
    await daemon.ingest(web, "/plain-web");
    await daemon.ingest(worker, "/plain-worker");
    const stream = new URL("/stream", web.streamUrl).toString();
    renderSession({ streamUrl: web.streamUrl });
    await screen.findAllByText("/plain-web");
    expect(screen.queryByRole("combobox", { name: "Session" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Switch receiver",
      }),
    );
    // The prefilled display address is identical; clear it to make this an explicit edit.
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: stream },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findByRole("combobox", { name: "Session" });
    await selectSession("worker");
    await screen.findAllByText("/plain-worker");
    expect(screen.queryByText("/plain-web")).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Session" }).textContent,
    ).toContain("worker");
    expect(screen.queryByText("Envelope limit")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await screen.findByRole("dialog", { name: "Settings" });
    expect(
      (await screen.findByLabelText<HTMLInputElement>("Envelope limit")).value,
    ).toBe("500");
    expect(
      screen.getByRole("button", { name: "Apply envelope limit" }),
    ).not.toBeNull();
  } finally {
    cleanup();
    await daemon.stop();
  }
}, 15_000);

test("an empty receiver discovers the first session when it starts without reconnecting manually", async () => {
  let now = Date.now();
  const daemon = await startDaemon(() => now);
  try {
    const reservation = await daemon.create("expired");
    daemon.plane.sessionStore.close(reservation.id);
    now += SESSION_RETENTION_MS + 1;
    daemon.plane.sessionStore.pruneExpired();
    renderSession({
      streamUrl: new URL("/stream", reservation.streamUrl).toString(),
    });
    await screen.findByRole("combobox", { name: "Session" });
    fireEvent.click(screen.getByRole("combobox", { name: "Session" }));
    await screen.findByText("No sessions available.");
    const web = await daemon.create("new-run");
    await daemon.ingest(web, "/late-start");
    fireEvent.keyDown(
      screen.getByRole("combobox", { name: "Search sessions" }),
      { key: "Escape" },
    );
    refreshSessions();
    await screen.findAllByText("/late-start");
  } finally {
    cleanup();
    await daemon.stop();
  }
}, 15_000);

test("a lost daemon stream offers Reconnect before any session is picked", async () => {
  let now = Date.now();
  const daemon = await startDaemon(() => now);
  let stopped = false;
  try {
    const reservation = await daemon.create("expired");
    daemon.plane.sessionStore.close(reservation.id);
    now += SESSION_RETENTION_MS + 1;
    daemon.plane.sessionStore.pruneExpired();
    renderSession({
      streamUrl: new URL("/stream", reservation.streamUrl).toString(),
    });
    await screen.findByRole("combobox", { name: "Session" });
    expect(
      screen.getByRole("status", { name: "Capture state" }).textContent,
    ).toBe("Choose a capture");
    await daemon.stop();
    stopped = true;
    await waitFor(
      () =>
        expect(
          screen.getByRole("status", { name: "Capture state" }).textContent,
        ).toBe("Connection lost"),
      { timeout: 7000 },
    );
    expect(screen.getByRole("button", { name: "Reconnect" })).not.toBeNull();
  } finally {
    cleanup();
    if (!stopped) await daemon.stop();
  }
}, 15_000);

test("reconnecting a plain receiver after daemon restart never selects a stale directory entry", async () => {
  const first = await startDaemon();
  let second: Awaited<ReturnType<typeof startDaemon>> | undefined;
  try {
    const old = await first.create("old-run");
    await first.ingest(old, "/before-restart");
    renderSession(old);
    await screen.findAllByText("/before-restart");
    await screen.findByRole("combobox", { name: "Session" });
    fireEvent.click(screen.getByRole("combobox", { name: "Session" }));
    await screen.findByRole("option", { name: /^old-run ·/ });
    fireEvent.keyDown(
      screen.getByRole("combobox", { name: "Search sessions" }),
      { key: "Escape" },
    );
    await first.stop();
    await screen.findByText("Receiver unavailable", { exact: true });
    second = await startDaemon(Date.now, first.port);
    const current = await second.create("current-run");
    await second.ingest(current, "/after-restart");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Switch receiver",
      }),
    );
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("Receiver endpoint"), {
      target: { value: `http://127.0.0.1:${first.port}/stream` },
    });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findAllByText("/after-restart");
    expect(screen.queryByText("/before-restart")).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Session" }).textContent,
    ).toContain("current-run");
  } finally {
    cleanup();
    if (second) await second.stop();
    else await first.stop();
  }
}, 15_000);

test.each([1, 2])(
  "retrying a failed CLI-selected stream keeps that session instead of discovering another run (failures: %i)",
  async (failures) => {
    const daemon = await startDaemon(() => 1_700_000_000_000);
    try {
      const web = await daemon.create("web");
      const worker = await daemon.create("worker");
      await daemon.ingest(web, "/retry-web");
      await daemon.ingest(worker, "/retry-worker");
      let failuresLeft = failures;
      vi.stubGlobal(
        "EventSource",
        class extends NodeEventSource {
          constructor(url: string) {
            super(url, {
              fetch: (input, init) => {
                if (
                  failuresLeft > 0 &&
                  new URL(url).pathname === new URL(worker.streamUrl).pathname
                ) {
                  failuresLeft -= 1;
                  return Promise.resolve(new Response(null, { status: 503 }));
                }
                return fetch(input, init);
              },
            });
          }
        },
      );
      renderSession(worker);
      if (failures === 2) {
        // The first retry fails too and must not switch to another run.
        await screen.findByRole("alert", { name: "Receiver connection error" });
        fireEvent.click(screen.getByRole("button", { name: "Connect" }));
        await waitFor(() => expect(failuresLeft).toBe(0));
      }
      await screen.findByRole("alert", { name: "Receiver connection error" });
      fireEvent.click(screen.getByRole("button", { name: "Connect" }));
      await screen.findAllByText("/retry-worker");
      expect(screen.queryByText("/retry-web")).toBeNull();
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", { name: "Session" }).textContent,
        ).toContain("worker"),
      );
    } finally {
      cleanup();
      await daemon.stop();
    }
  },
  15_000,
);

test("a CLI viewer query link discovers both runs and switches between them", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    const worker = await daemon.create("worker");
    await daemon.ingest(web, "/link-web");
    await daemon.ingest(worker, "/link-worker");
    renderSession(
      { streamUrl: new URL("/stream", web.streamUrl).toString() },
      true,
    );
    await screen.findAllByText("/link-web");
    expect(window.location.search).toBe("");
    await selectSession("worker");
    await screen.findAllByText("/link-worker");
    expect(window.location.search).toBe("");
    expect(screen.queryByText("/link-web")).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Session" }).textContent,
      ).toContain("worker"),
    );
  } finally {
    cleanup();
    await daemon.stop();
  }
}, 15_000);

test("a CLI session link opens that session, not the first one", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    const worker = await daemon.create("worker");
    await daemon.ingest(web, "/linked-web");
    await daemon.ingest(worker, "/linked-worker");
    const link = new URL(getLocalUiConnectionUrl(worker.streamUrl)!);
    expect(link.toString()).not.toContain("cap");
    window.history.replaceState(null, "", `/${link.search}`);
    renderViewer();
    await screen.findAllByText("/linked-worker");
    expect(screen.queryByText("/linked-web")).toBeNull();
    expect(screen.queryByText(/Session not found/)).toBeNull();
    expect(window.location.search).toBe("");
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Session" }).textContent,
      ).toContain("worker"),
    );
  } finally {
    cleanup();
    await daemon.stop();
  }
}, 15_000);

test("retrying a failed session link still opens the linked session", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    const worker = await daemon.create("worker");
    await daemon.ingest(web, "/retry-link-web");
    await daemon.ingest(worker, "/retry-link-worker");
    let failInitialStream = true;
    vi.stubGlobal(
      "EventSource",
      class extends NodeEventSource {
        constructor(url: string) {
          super(url, {
            fetch: (input, init) => {
              if (failInitialStream && new URL(url).pathname === "/stream") {
                failInitialStream = false;
                return Promise.resolve(new Response(null, { status: 503 }));
              }
              return fetch(input, init);
            },
          });
        }
      },
    );
    const link = new URL(getLocalUiConnectionUrl(worker.streamUrl)!);
    window.history.replaceState(null, "", `/${link.search}`);
    renderViewer();
    await screen.findByRole("alert", { name: "Receiver connection error" });
    fireEvent.click(screen.getByRole("button", { name: "Connect" }));
    await screen.findAllByText("/retry-link-worker");
    expect(screen.queryByText("/retry-link-web")).toBeNull();
  } finally {
    cleanup();
    await daemon.stop();
  }
}, 15_000);

test("a session link for an unknown session says so and falls back to the first session", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    const worker = await daemon.create("worker");
    await daemon.ingest(web, "/fallback-web");
    await daemon.ingest(worker, "/fallback-worker");
    const url = new URL("/stream", web.streamUrl).toString();
    window.history.replaceState(
      null,
      "",
      `/?${new URLSearchParams({ url, session: "gone" })}`,
    );
    renderViewer();
    await screen.findAllByText("/fallback-web");
    expect(screen.queryByText("/fallback-worker")).toBeNull();
    expect(window.location.search).toBe("");
    expect(
      await screen.findByText("Session not found, showing web"),
    ).toBeTruthy();
    await selectSession("worker");
    await screen.findAllByText("/fallback-worker");
    expect(screen.queryByText("Session not found, showing web")).toBeNull();
  } finally {
    cleanup();
    await daemon.stop();
  }
}, 15_000);

test("a session lifecycle refresh immediately replaces a stale Capturing badge with Saved", async () => {
  const daemon = await startDaemon();
  try {
    const session = await daemon.create("close-preview");
    const view = render(
      <SessionSwitcher
        directoryUrl={session.directoryUrl}
        streamUrl={session.streamUrl}
        onSelect={() => {}}
      />,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Session" }).textContent,
      ).toContain("Capturing"),
    );
    const response = await fetch(
      `http://127.0.0.1:${daemon.port}/_local/v1/sessions/${session.id}/close`,
      { method: "POST", headers },
    );
    expect(response.ok).toBe(true);
    view.rerender(
      <SessionSwitcher
        directoryUrl={session.directoryUrl}
        streamUrl={session.streamUrl}
        onSelect={() => {}}
        refreshKey="closed"
      />,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Session" }).textContent,
      ).toContain("Saved"),
    );
  } finally {
    cleanup();
    await daemon.stop();
  }
});

test("close, archive replay, clear and disconnect keep the viewer lifecycle stable", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    const worker = await daemon.create("worker");
    await daemon.ingest(web, "/archived-web");
    await daemon.ingest(worker, "/running-worker");
    renderSession(web);
    await screen.findAllByText("/archived-web");
    daemon.plane.sessionStore.close(web.id);
    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "Capture state" }).textContent,
      ).toBe("Saved capture"),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await selectSession("worker");
    await screen.findAllByText("/running-worker");
    await selectSession("web");
    await screen.findAllByText("/archived-web");
    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "Capture state" }).textContent,
      ).toBe("Saved capture"),
    );
    fireEvent.click(captureAction("Clear view"));
    await screen.findByRole("heading", {
      name: "No events displayed",
    });
    expect(screen.queryByLabelText("Receiver endpoint")).toBeNull();
    expect(
      screen.getByRole("complementary", { name: "Workspace navigation" }),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reload capture" }));
    await screen.findAllByText("/archived-web");
    fireEvent.click(captureAction("Disconnect viewer"));
    await screen.findByRole("heading", {
      name: "Capture a local session",
    });
    expect(screen.queryByRole("combobox", { name: "Session" })).toBeNull();
    expect(
      daemon.plane.sessionStore.getRetention(web.id).getSettings()
        .retainedEnvelopes,
    ).toBe(1);
    cleanup();
    renderViewer();
    await screen.findByRole("heading", {
      name: "Capture a local session",
    });
    expect(screen.queryByText("/archived-web")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  } finally {
    cleanup();
    await daemon.stop();
  }
}, 15_000);

test("hosted standalone receiver edits retention without losing saved events", async () => {
  const retention = createLocalRetentionBuffer(500);
  const { server, port } = await tryListen(
    buildApp(retention.buffer, { uiActions: true, retention }),
    0,
    "127.0.0.1",
  );
  try {
    const streamUrl = `http://127.0.0.1:${port}/stream`;
    await fetch(streamUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-sentry-envelope" },
      body: '{}\n{"type":"event"}\n{"message":"saved standalone event"}\n',
    });
    renderSession({ streamUrl });
    await screen.findByRole("button", { name: /^View event:/ });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    const input =
      await screen.findByLabelText<HTMLInputElement>("Envelope limit");
    fireEvent.change(input, { target: { value: "1000" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Apply envelope limit" }),
    );
    await waitFor(() =>
      expect(retention.getSettings().maxEnvelopes).toBe(1000),
    );
    await waitFor(() => expect(input.value).toBe("1000"));
    expect(retention.buffer.read({ all: true })).toHaveLength(1);
  } finally {
    cleanup();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
});

test("a new session link in an open tab switches to that run's sessions", async () => {
  // `sentry local run` restarted on another port, and its link was pasted into the open tab.
  const first = await startDaemon();
  const second = await startDaemon();
  try {
    const web = await first.create("web");
    await first.ingest(web, "/first-run");
    renderSession(web);
    await screen.findAllByText("/first-run");
    await screen.findByRole("combobox", { name: "Session" });
    await first.stop();
    const api = await second.create("api");
    await second.ingest(api, "/second-run");
    await act(async () => {
      window.location.hash = new URLSearchParams({
        stream: api.streamUrl,
        directory: api.directoryUrl,
      }).toString();
    });
    await screen.findAllByText("/second-run");
    expect(screen.queryByText("/first-run")).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Session" }).textContent,
      ).toContain("api"),
    );
    expect(screen.queryByText(/Could not refresh sessions/)).toBeNull();
    await waitFor(() => expect(window.location.hash).toBe(""));
  } finally {
    cleanup();
    await first.stop();
    await second.stop();
  }
});

test("a pasted link with a stream the viewer refuses still leaves the address bar", async () => {
  const daemon = await startDaemon();
  try {
    const web = await daemon.create("web");
    await daemon.ingest(web, "/first-run");
    renderSession(web);
    await screen.findAllByText("/first-run");
    await act(async () => {
      window.location.hash = new URLSearchParams({
        stream: "https://collector.example.com/stream",
        directory: web.directoryUrl,
      }).toString();
    });
    await waitFor(() => expect(window.location.hash).toBe(""));
    expect(screen.getAllByText("/first-run").length).toBeGreaterThan(0);
  } finally {
    cleanup();
    await daemon.stop();
  }
});
