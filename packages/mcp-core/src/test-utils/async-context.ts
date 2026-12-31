import { AsyncLocalStorage } from "node:async_hooks";
import {
  getDefaultCurrentScope,
  getDefaultIsolationScope,
  type Scope,
  setAsyncContextStrategy,
} from "@sentry/core";

/**
 * Lets a tool call find its active span. The MCP instrumentation activates the
 * request span through the async context strategy, as @sentry/node and
 * @sentry/cloudflare do in production.
 */
export function setAsyncLocalStorageStrategy(): void {
  const storage = new AsyncLocalStorage<{
    scope: Scope;
    isolationScope: Scope;
  }>();
  const getScopes = () =>
    storage.getStore() ?? {
      scope: getDefaultCurrentScope(),
      isolationScope: getDefaultIsolationScope(),
    };
  setAsyncContextStrategy({
    withScope: (callback) => {
      const scope = getScopes().scope.clone();
      return storage.run({ ...getScopes(), scope }, () => callback(scope));
    },
    withSetScope: (scope, callback) =>
      storage.run({ ...getScopes(), scope }, () => callback(scope)),
    withIsolationScope: (callback) => {
      const isolationScope = getScopes().isolationScope.clone();
      return storage.run(
        { scope: getScopes().scope.clone(), isolationScope },
        () => callback(isolationScope),
      );
    },
    withSetIsolationScope: (isolationScope, callback) =>
      storage.run({ scope: getScopes().scope.clone(), isolationScope }, () =>
        callback(isolationScope),
      ),
    getCurrentScope: () => getScopes().scope,
    getIsolationScope: () => getScopes().isolationScope,
  });
}
