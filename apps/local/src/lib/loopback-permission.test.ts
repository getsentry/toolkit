import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  requestLoopbackAccess,
  useLoopbackPermission,
} from "./loopback-permission.ts";

function setPermissions(query: unknown) {
  Object.defineProperty(navigator, "permissions", {
    configurable: true,
    value: { query },
  });
}

function stubPermission(state: PermissionState) {
  const status = new EventTarget() as PermissionStatus & { state: string };
  Object.defineProperty(status, "state", { value: state, writable: true });
  const query = vi.fn().mockResolvedValue(status);
  setPermissions(query);
  return { status, query };
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "permissions");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("a viewer served from localhost never asks", () => {
  const { query } = stubPermission("prompt");
  const { result } = renderHook(() => useLoopbackPermission("localhost"));
  expect(result.current).toBe("granted");
  expect(query).not.toHaveBeenCalled();
});

test("the hosted viewer reads loopback-network and follows changes", async () => {
  const { status, query } = stubPermission("denied");
  const { result } = renderHook(() =>
    useLoopbackPermission("local.sentry.dev"),
  );
  await waitFor(() => expect(result.current).toBe("denied"));
  // The older local-network-access name crashes some Chrome versions.
  expect(query).toHaveBeenCalledWith({ name: "loopback-network" });
  act(() => {
    status.state = "granted";
    status.dispatchEvent(new Event("change"));
  });
  expect(result.current).toBe("granted");
});

test("a browser without the permission shows nothing", async () => {
  const query = vi.fn().mockRejectedValue(new TypeError("unknown name"));
  setPermissions(query);
  const { result } = renderHook(() =>
    useLoopbackPermission("local.sentry.dev"),
  );
  await waitFor(() => expect(query).toHaveBeenCalled());
  expect(result.current).toBe("unsupported");
});

test("asking reaches the receiver's own localhost port", () => {
  const fetch = vi.fn().mockResolvedValue(new Response());
  vi.stubGlobal("fetch", fetch);
  requestLoopbackAccess("http://127.0.0.1:9000/stream");
  requestLoopbackAccess("https://receiver.example/stream");
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
    "http://127.0.0.1:9000/health",
    "http://localhost:8969/health",
  ]);
  expect(fetch.mock.calls[0]?.[1]).toMatchObject({
    mode: "no-cors",
    targetAddressSpace: "loopback",
  });
});
