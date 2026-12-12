import { useCallback, useSyncExternalStore } from "react";
import type { ConnectionState } from "./presentation.ts";
import type { ViewerSession } from "./session-directory.ts";
import { parseStreamEndpoint } from "./spotlight.ts";

export function validDate(timestamp: number | undefined): Date | undefined {
  return typeof timestamp === "number" &&
    Number.isSafeInteger(timestamp) &&
    timestamp > 0 &&
    timestamp <= 8.64e15
    ? new Date(timestamp)
    : undefined;
}

const MAX_TIMEOUT = 2_147_483_647;

/** A frozen receiver deadline needs one wake-up, with long delays bounded safely. */
export function useCaptureExpired(deadline: number | undefined): boolean {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (deadline === undefined) return () => {};
      let timer: ReturnType<typeof setTimeout> | undefined;
      const check = () => {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          notify();
          return;
        }
        timer = setTimeout(check, Math.min(remaining, MAX_TIMEOUT));
      };
      check();
      return () => clearTimeout(timer);
    },
    [deadline],
  );
  const getSnapshot = useCallback(
    () => deadline !== undefined && Date.now() >= deadline,
    [deadline],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export type CaptureStatusInput = {
  streamUrl: string | null;
  connection: ConnectionState;
  isClosed: boolean;
  expiresAt?: number | undefined;
  session?: ViewerSession | undefined;
  isAwaitingSession?: boolean;
};

export type CaptureTone = "live" | "connecting" | "lost" | "saved" | "idle";

/** What the capture is doing, in the words and color every view uses. */
export function useCaptureStatus({
  streamUrl,
  connection,
  isClosed,
  expiresAt,
  session,
  isAwaitingSession = false,
}: CaptureStatusInput): { label: string; tone: CaptureTone } {
  const endpoint = parseStreamEndpoint(streamUrl);
  const currentSession = session?.streamUrl === streamUrl ? session : undefined;
  const awaiting = isAwaitingSession || !endpoint;
  const saved = !awaiting && (isClosed || currentSession?.state === "retained");
  const savedUntil = saved
    ? validDate(expiresAt ?? currentSession?.expiresAt)
    : undefined;
  const expired = useCaptureExpired(savedUntil?.getTime());
  if (awaiting) return { label: "Choose a capture", tone: "idle" };
  if (saved)
    return {
      label: expired ? "Saved capture expired" : "Saved capture",
      tone: "saved",
    };
  if (connection === "connected") return { label: "Capturing", tone: "live" };
  if (connection === "connecting" || connection === "reconnecting")
    return { label: "Connecting", tone: "connecting" };
  return { label: "Connection lost", tone: "lost" };
}
