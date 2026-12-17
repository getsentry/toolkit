import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { LogLevelBadge } from "./log-level-badge.tsx";

afterEach(cleanup);

test.each([
  ["fatal", "lucide-octagon-x"],
  ["error", "lucide-circle-x"],
  ["warn", "lucide-triangle-alert"],
  ["warning", "lucide-triangle-alert"],
  ["info", "lucide-info"],
  ["debug", "lucide-bug"],
  ["trace", "lucide-bug"],
])("%s logs show their level with the %s icon", (level, icon) => {
  render(<LogLevelBadge level={level} />);
  const badge = screen.getByText(level);
  expect(badge.querySelector("svg")?.classList.contains(icon)).toBe(true);
});

test("unknown levels show their text without an icon", () => {
  render(<LogLevelBadge level="notice" />);
  expect(screen.getByText("notice").querySelector("svg")).toBeNull();
});
