/**
 * Per-call cancellation. The MCP SDK gives each tool call an `AbortSignal`
 * that fires when the client cancels the call. The server context is shared
 * by every call on a session, so the signal goes on a per-call copy instead,
 * and caches keyed by context look through that copy to the session context.
 */
import type { ServerContext } from "../../types";
import type { TipHistory } from "../side-quests";

/** The context each per-call copy was derived from. */
const sessionContexts = new WeakMap<ServerContext, ServerContext>();

export interface CallState {
  signal?: AbortSignal | undefined;
  /** The call's own side quest history, which writes once its result is ready. */
  tipHistory?: TipHistory | undefined;
}

/**
 * `context` for one tool call, with that call's `signal` and `tipHistory`.
 * Without either, the context is returned as is.
 */
export function withCallState(
  context: ServerContext,
  { signal, tipHistory }: CallState,
): ServerContext {
  if (!signal && !tipHistory) {
    return context;
  }
  const callContext = {
    ...context,
    ...(signal && { signal }),
    ...(tipHistory && { tipHistory }),
  };
  sessionContexts.set(callContext, getSessionContext(context));
  return callContext;
}

/**
 * The context `context` was derived from by {@link withCallState}, or
 * `context` itself. Key state shared across calls, such as caches, on this,
 * and run shared lookups with it so one call's cancellation never fails
 * another call that waits on the same lookup.
 */
export function getSessionContext(context: ServerContext): ServerContext {
  return sessionContexts.get(context) ?? context;
}
