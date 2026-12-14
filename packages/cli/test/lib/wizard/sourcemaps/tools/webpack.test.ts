import { select } from "@clack/prompts";
import fs from "node:fs";

import { modifyWebpackConfig } from "../../../../../src/lib/wizard/sourcemaps/tools/webpack.js";

import { vi, it, expect, describe, afterEach } from "vitest";

function updateFileContent(content: string): void {
  fileContent = content;
}

let fileContent = "";

vi.mock("@clack/prompts", () => {
  return {
    log: {
      info: vi.fn(),
      success: vi.fn(),
      warn: vi.fn(),
    },
    select: vi.fn().mockImplementation(() => Promise.resolve(true)),
    isCancel: vi.fn().mockReturnValue(false),
  };
});

vi.spyOn(fs.promises, "readFile").mockImplementation(() =>
  Promise.resolve(fileContent),
);

const writeFileSpy = vi
  .spyOn(fs.promises, "writeFile")
  .mockImplementation(() => Promise.resolve(void 0));

const noSourcemapNoPluginsPojo = `module.exports = {
  entry: "./src/index.js",
  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },
};`;

const noSourcemapNoPluginsPojoResult = `const {
  sentryWebpackPlugin
} = require("@sentry/bundler-plugins/webpack");

module.exports = {
  entry: "./src/index.js",

  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },

  plugins: [sentryWebpackPlugin({
    authToken: process.env.SENTRY_AUTH_TOKEN,
    org: "my-org",
    project: "my-project"
  })]
};`;

const noSourcemapsNoPluginsId = `const config = {
  entry: "./src/index.js",

  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },
};

module.exports = config;`;

const noSourcemapsNoPluginsIdResult = `const {
  sentryWebpackPlugin
} = require("@sentry/bundler-plugins/webpack");

const config = {
  entry: "./src/index.js",

  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },

  plugins: [sentryWebpackPlugin({
    authToken: process.env.SENTRY_AUTH_TOKEN,
    org: "my-org",
    project: "my-project"
  })]
};

module.exports = config;`;

const hiddenSourcemapNoPluginsId = `const config = {
  entry: "./src/index.js",

  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },

  devtool: "hidden-cheap-source-map",
};

module.exports = config;
    `;
const hiddenSourcemapNoPluginsIdResult = `const {
  sentryWebpackPlugin
} = require("@sentry/bundler-plugins/webpack");

const config = {
  entry: "./src/index.js",

  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },

  devtool: "hidden-cheap-source-map",

  plugins: [sentryWebpackPlugin({
    authToken: process.env.SENTRY_AUTH_TOKEN,
    org: "my-org",
    project: "my-project"
  })]
};

module.exports = config;`;

const arbitrarySourcemapNoPluginsId = `
const config = {
  entry: "./src/index.js",

  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },

  devtool: getSourcemapSetting(),
};

module.exports = config;
    `;
const arbitrarySourcemapNoPluginsIdResult = `const {
  sentryWebpackPlugin
} = require("@sentry/bundler-plugins/webpack");

const config = {
  entry: "./src/index.js",

  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },

  devtool: getSourcemapSetting(),

  plugins: [sentryWebpackPlugin({
    authToken: process.env.SENTRY_AUTH_TOKEN,
    org: "my-org",
    project: "my-project"
  })]
};

module.exports = config;`;

const noSourcemapUndefinedPluginsPojo = `module.exports = {
  entry: "./src/index.js",
  plugins: undefined,
  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },
};`;

const noSourcemapUndefinedPluginsPojoResult = `const {
  sentryWebpackPlugin
} = require("@sentry/bundler-plugins/webpack");

module.exports = {
  entry: "./src/index.js",
  plugins: [sentryWebpackPlugin({
    authToken: process.env.SENTRY_AUTH_TOKEN,
    org: "my-org",
    project: "my-project"
  })],
  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },
};`;

const noSourcemapPluginsPojo = `module.exports = {
  entry: "./src/index.js",
  plugins: [
    new HtmlWebpackPlugin(),
    new MiniCssExtractPlugin(),
  ],
  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },
};`;

const noSourcemapPluginsPojoResult = `const {
  sentryWebpackPlugin
} = require("@sentry/bundler-plugins/webpack");

module.exports = {
  entry: "./src/index.js",
  plugins: [new HtmlWebpackPlugin(), new MiniCssExtractPlugin(), sentryWebpackPlugin({
    authToken: process.env.SENTRY_AUTH_TOKEN,
    org: "my-org",
    project: "my-project"
  })],
  output: {
    filename: "main.js",
    path: path.resolve(__dirname, "build"),
  },
};`;

describe("modifyWebpackConfig", () => {
  afterEach(() => {
    fileContent = "";
    vi.clearAllMocks();
  });

  it.each([
    [
      "no sourcemap option, no plugins, object",
      noSourcemapNoPluginsPojo,
      noSourcemapNoPluginsPojoResult,
    ],
    [
      "no sourcemap option, no plugins, identifier",
      noSourcemapsNoPluginsId,
      noSourcemapsNoPluginsIdResult,
    ],
    [
      "hidden sourcemap option, no plugins, identifier",
      hiddenSourcemapNoPluginsId,
      hiddenSourcemapNoPluginsIdResult,
    ],
    [
      "arbitrary sourcemap option, no plugins, identifier",
      arbitrarySourcemapNoPluginsId,
      arbitrarySourcemapNoPluginsIdResult,
    ],
    [
      "no sourcemap option, plugins, object",
      noSourcemapUndefinedPluginsPojo,
      noSourcemapUndefinedPluginsPojoResult,
    ],
    [
      "no sourcemap option, plugins, object",
      noSourcemapPluginsPojo,
      noSourcemapPluginsPojoResult,
    ],
  ])(
    "adds plugin to the webpack config without exposing source maps (%s)",
    async (_, originalCode, expectedCode) => {
      updateFileContent(originalCode);

      //   updateFileContent(originalCode);
      const addedCode = await modifyWebpackConfig(
        "",
        {
          authToken: "",
          orgSlug: "my-org",
          projectSlug: "my-project",
          selfHosted: false,
          url: "https://sentry.io/",
        },
        "@sentry/bundler-plugins/webpack",
      );

      expect(writeFileSpy).toHaveBeenCalledTimes(1);
      const fileContent = writeFileSpy.mock.calls[0]?.[1];
      expect(fileContent).toBe(expectedCode);
      expect(addedCode).toBe(true);
    },
  );

  it("adds the url parameter to the webpack plugin options if self-hosted", async () => {
    updateFileContent(noSourcemapNoPluginsPojo);

    const addedCode = await modifyWebpackConfig(
      "",
      {
        authToken: "",
        orgSlug: "my-org",
        projectSlug: "my-project",
        selfHosted: true,
        url: "https://santry.io/",
      },
      "@sentry/bundler-plugins/webpack",
    );

    expect(writeFileSpy).toHaveBeenCalledTimes(1);
    const fileContent = writeFileSpy.mock.calls[0]?.[1];
    expect(fileContent).toContain('url: "https://santry.io/"');
    expect(addedCode).toBe(true);
  });

  it.each([
    ["a variable", "existingPlugins"],
    ["a call", "getPlugins()"],
  ])("keeps the plugins when plugins is %s", async (_kind, plugins) => {
    updateFileContent(`module.exports = {
  entry: "./src/index.js",
  plugins: ${plugins},
};`);

    const addedCode = await modifyWebpackConfig(
      "",
      {
        authToken: "",
        orgSlug: "my-org",
        projectSlug: "my-project",
        selfHosted: false,
        url: "https://sentry.io/",
      },
      "@sentry/bundler-plugins/webpack",
    );

    expect(addedCode).toBe(true);
    const fileContent = writeFileSpy.mock.calls[0]?.[1];
    expect(fileContent).toContain(
      `plugins: [...${plugins}, sentryWebpackPlugin(`,
    );
  });

  const options = {
    authToken: "",
    orgSlug: "my-org",
    projectSlug: "my-project",
    selfHosted: false,
    url: "https://sentry.io/",
  };

  it.each(["false", '"eval"'])(
    "removes devtool: %s after confirmation",
    async (value) => {
      updateFileContent(`module.exports = { devtool: ${value} };`);

      await modifyWebpackConfig("", options, "@sentry/bundler-plugins/webpack");

      expect(select).toHaveBeenCalledTimes(1);
      const written = writeFileSpy.mock.calls[0]?.[1];
      expect(written).not.toContain("devtool");
      expect(written).toContain("sentryWebpackPlugin(");
    },
  );

  it("keeps devtool: false if the user declines", async () => {
    vi.mocked(select).mockResolvedValueOnce(false);
    updateFileContent("module.exports = { devtool: false };");

    await modifyWebpackConfig("", options, "@sentry/bundler-plugins/webpack");

    const written = writeFileSpy.mock.calls[0]?.[1];
    expect(written).toContain("devtool: false");
    expect(written).toContain("sentryWebpackPlugin(");
  });

  it("keeps devtool: false without asking if SourceMapDevToolPlugin is used", async () => {
    updateFileContent(
      "module.exports = { devtool: false, plugins: [new webpack.SourceMapDevToolPlugin({})] };",
    );

    await modifyWebpackConfig("", options, "@sentry/bundler-plugins/webpack");

    expect(select).not.toHaveBeenCalled();
    const written = writeFileSpy.mock.calls[0]?.[1];
    expect(written).toContain("devtool: false");
  });

  it.each(["source-map", "nosources-source-map", "eval-source-map"])(
    'keeps devtool: "%s" without asking',
    async (value) => {
      updateFileContent(`module.exports = { devtool: "${value}" };`);

      await modifyWebpackConfig("", options, "@sentry/bundler-plugins/webpack");

      expect(select).not.toHaveBeenCalled();
      const written = writeFileSpy.mock.calls[0]?.[1];
      expect(written).toContain(`devtool: "${value}"`);
    },
  );
});
