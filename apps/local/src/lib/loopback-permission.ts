import { useEffect, useState } from "react";
import { DEFAULT_STREAM_URL, isLoopbackHost } from "./spotlight.ts";

/**
 * Whether the browser lets this page reach receivers on localhost.
 *
 * Chrome gates requests from a public HTTPS page, like local.sentry.dev, to
 * localhost behind the `loopback-network` permission. A viewer served from
 * localhost never needs it. `unsupported` means the browser has no such
 * permission, so there is nothing to ask for.
 */
export type LoopbackPermission =
  | "granted"
  | "prompt"
  | "denied"
  | "unsupported";

/** Read the permission once, and follow changes the user makes in site settings. */
export function useLoopbackPermission(
  hostname = window.location.hostname,
): LoopbackPermission {
  const [state, setState] = useState<LoopbackPermission>(() =>
    isLoopbackHost(hostname) ? "granted" : "unsupported",
  );
  useEffect(() => {
    if (isLoopbackHost(hostname) || !("permissions" in navigator)) return;
    let status: PermissionStatus | undefined;
    let active = true;
    const update = () => {
      if (active && status) setState(status.state);
    };
    // Never query the older `local-network-access` name: it crashes the
    // renderer in some Chrome versions, and try/catch cannot stop that.
    navigator.permissions
      .query({ name: "loopback-network" as PermissionName })
      .then((result) => {
        status = result;
        update();
        status.addEventListener("change", update);
      })
      .catch(() => {
        // The browser does not know this permission.
      });
    return () => {
      active = false;
      status?.removeEventListener("change", update);
    };
  }, [hostname]);
  return state;
}

/**
 * Make Chrome show its local network prompt. Any request to localhost from a
 * click does it; the response is never read.
 */
export function requestLoopbackAccess(endpoint: string): void {
  let target: URL;
  try {
    target = new URL(endpoint);
  } catch {
    target = new URL(DEFAULT_STREAM_URL);
  }
  if (!isLoopbackHost(target.hostname)) target = new URL(DEFAULT_STREAM_URL);
  const init = {
    mode: "no-cors",
    targetAddressSpace: "loopback",
  } as RequestInit;
  void fetch(new URL("/health", target), init).catch(() => {
    // Nothing listens there, or the user said no; the permission state
    // tells the card what happened.
  });
}
