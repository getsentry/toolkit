/**
 * When a process of a `sentry local run` may start, given the processes its
 * process-compose `depends_on` names.
 */

/** The `condition`s that are supported. */
export const DEPENDENCY_CONDITIONS = [
  "process_started",
  "process_completed",
  "process_completed_successfully",
  "process_healthy",
] as const;

export type Dependency = {
  name: string;
  condition: (typeof DEPENDENCY_CONDITIONS)[number];
};

/** What a dependency has done so far. */
export type DependencyState = {
  started: boolean;
  /** Whether its last readiness check passed. */
  ready: boolean;
  /** Whether it ended on its own, or won't start at all. */
  ended: boolean;
  succeeded: boolean;
};

/** Whether one dependency lets its dependent start. */
function check(
  condition: Dependency["condition"],
  { started, ready, ended, succeeded }: DependencyState,
): "met" | "waiting" | "failed" {
  const met = {
    process_started: started,
    process_completed: ended,
    process_completed_successfully: ended && succeeded,
    // A process that ended while ready still counts, as in process-compose.
    process_healthy: ready,
  }[condition];
  if (met) {
    return "met";
  }
  return ended ? "failed" : "waiting";
}

/**
 * Whether a process may start: `met`, `waiting`, or the dependency that can
 * no longer meet its condition.
 */
export function dependencyStatus(
  dependencies: readonly Dependency[],
  stateOf: (name: string) => DependencyState,
): "met" | "waiting" | { failed: Dependency } {
  const results = dependencies.map((dependency) => ({
    dependency,
    status: check(dependency.condition, stateOf(dependency.name)),
  }));
  const failed = results.find(({ status }) => status === "failed");
  if (failed) {
    return { failed: failed.dependency };
  }
  return results.every(({ status }) => status === "met") ? "met" : "waiting";
}

/** The processes of a dependency cycle, if there is one, in order. */
export function findCycle(
  dependenciesOf: ReadonlyMap<string, readonly string[]>,
): string[] | undefined {
  const cleared = new Set<string>();
  const visit = (name: string, path: string[]): string[] | undefined => {
    if (path.includes(name)) {
      return [...path.slice(path.indexOf(name)), name];
    }
    if (cleared.has(name)) {
      return;
    }
    for (const next of dependenciesOf.get(name) ?? []) {
      const cycle = visit(next, [...path, name]);
      if (cycle) {
        return cycle;
      }
    }
    cleared.add(name);
    return;
  };
  for (const name of dependenciesOf.keys()) {
    const cycle = visit(name, []);
    if (cycle) {
      return cycle;
    }
  }
  return;
}
