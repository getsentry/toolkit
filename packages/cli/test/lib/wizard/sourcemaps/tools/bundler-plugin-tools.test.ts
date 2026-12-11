import { stripVTControlCharacters } from "node:util";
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

import {
  configureEsbuildPlugin,
  getEsbuildCodeSnippet,
} from "../../../../../src/lib/wizard/sourcemaps/tools/esbuild.js";
import {
  configureRollupPlugin,
  getRollupCodeSnippet,
} from "../../../../../src/lib/wizard/sourcemaps/tools/rollup.js";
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

describe("copy-paste config snippets", () => {
  it.each([
    ["rollup", getRollupCodeSnippet, "output.sourcemap"],
    ["esbuild", getEsbuildCodeSnippet, "sourcemap"],
  ])(
    "leaves the %s source map setting unset",
    (_bundler, getSnippet, setting) => {
      const snippet = stripVTControlCharacters(
        getSnippet(options, "@sentry/bundler-plugins/x"),
      );

      expect(snippet).toContain(`Leave \`${setting}\` unset`);
      expect(snippet).toContain("sourcemaps: { delete: true }");
      expect(snippet).not.toMatch(/^\s*sourcemap:/m);
      expect(snippet).toContain('org: "org"');
    },
  );
});
