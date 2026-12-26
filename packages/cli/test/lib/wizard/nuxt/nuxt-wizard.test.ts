import { describe, expect, it, vi } from "vitest";

import {
  buildOutroMessage,
  warnIfSdkKeepsSourceMaps,
} from "../../../../src/lib/wizard/nuxt/nuxt-wizard.js";
import { clack } from "../../../../src/lib/wizard/utils/clack/prompts.js";

vi.mock("../../../../src/lib/wizard/utils/clack/mcp-config.js", () => ({
  offerProjectScopedMcpConfig: vi.fn().mockResolvedValue(undefined),
}));

describe("buildOutroMessage", () => {
  it("names the SentryErrorButton component the wizard creates", () => {
    const message = buildOutroMessage(false, true);
    expect(message).toContain("`SentryErrorButton`");
    expect(message).not.toContain("SentryExampleButton");
  });

  it("points to the example page when one was created", () => {
    const message = buildOutroMessage(true, false);
    expect(message).toContain('"/sentry-example-page"');
    expect(message).not.toContain("SentryErrorButton");
  });
});

describe("warnIfSdkKeepsSourceMaps", () => {
  it.each(["^11.17.0", "11.0.0", "^10"])(
    "warns that %s keeps the client source maps",
    (version) => {
      const warn = vi.spyOn(clack.log, "warn").mockImplementation(() => {});
      warnIfSdkKeepsSourceMaps(version);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("sourcemaps.delete"),
      );
      warn.mockRestore();
    },
  );

  it.each(["^11.18.0", "11.22.0", "latest", undefined])(
    "does not warn for %s",
    (version) => {
      const warn = vi.spyOn(clack.log, "warn").mockImplementation(() => {});
      warnIfSdkKeepsSourceMaps(version);
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    },
  );
});
