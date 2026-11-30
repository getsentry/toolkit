import { beforeEach, describe, expect, it, vi } from "vitest";

const { ensureBundlerPluginMock } = vi.hoisted(() => ({
  ensureBundlerPluginMock: vi.fn(),
}));

vi.mock(
  "../../../../../src/lib/wizard/sourcemaps/utils/bundler-plugin.js",
  () => ({
    ensureBundlerPlugin: ensureBundlerPluginMock,
  }),
);

import { configureEsbuildPlugin } from "../../../../../src/lib/wizard/sourcemaps/tools/esbuild.js";
import { configureRollupPlugin } from "../../../../../src/lib/wizard/sourcemaps/tools/rollup.js";
import type { SourceMapUploadToolConfigurationFunction } from "../../../../../src/lib/wizard/sourcemaps/tools/types.js";
import { configureVitePlugin } from "../../../../../src/lib/wizard/sourcemaps/tools/vite.js";
import { configureWebPackPlugin } from "../../../../../src/lib/wizard/sourcemaps/tools/webpack.js";

const options = {
  authToken: "token",
  orgSlug: "org",
  projectSlug: "project",
  selfHosted: false,
  url: "https://sentry.io/",
  forceInstall: true,
};

describe("bundler plugin tool setups", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Only the plugin install matters here; stop the setup right after it.
    ensureBundlerPluginMock.mockRejectedValue(new Error("stop after install"));
  });

  it.each<[string, SourceMapUploadToolConfigurationFunction]>([
    ["vite", configureVitePlugin],
    ["webpack", configureWebPackPlugin],
    ["rollup", configureRollupPlugin],
    ["esbuild", configureEsbuildPlugin],
  ])(
    "passes forceInstall to the %s plugin install",
    async (bundler, configure) => {
      await expect(configure(options)).rejects.toThrow("stop after install");

      expect(ensureBundlerPluginMock).toHaveBeenCalledWith(bundler, true);
    },
  );
});
