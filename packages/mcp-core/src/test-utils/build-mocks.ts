/**
 * Builds `@sentry/mcp-server-mocks` once before the tests.
 *
 * Tests load the mocks package's build as plain JavaScript. Loading its
 * TypeScript source made Vitest transform and run the package again in every
 * test file, about 0.4s each.
 */
import { execFileSync } from "node:child_process";

export default function setup(): void {
  execFileSync("pnpm", ["run", "build"], {
    cwd: new URL("../../../mcp-server-mocks/", import.meta.url),
    stdio: "ignore",
  });
}
