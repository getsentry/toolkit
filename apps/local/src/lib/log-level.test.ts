import { expect, test } from "vitest";
import { logLevelTone } from "./log-level.ts";

test.each([
  ["fatal", "danger"],
  ["error", "danger"],
  ["warn", "warning"],
  ["WARNING", "warning"],
  ["info", "neutral"],
  ["debug", "muted"],
  ["trace", "muted"],
  ["notice", "neutral"],
  [undefined, "neutral"],
])("log level %s reads as %s", (level, tone) => {
  expect(logLevelTone(level)).toBe(tone);
});
