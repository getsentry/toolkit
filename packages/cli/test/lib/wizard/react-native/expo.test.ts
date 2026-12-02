import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { tmpdir } from "node:os";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  addWithSentryToAppConfigJson,
  getSentryAppConfigJsonCodeSnippet,
  isExpoCNG,
  patchExpoAppConfig,
} from "../../../../src/lib/wizard/react-native/expo.js";
import { type RNCliSetupConfigContent } from "../../../../src/lib/wizard/react-native/react-native-wizard.js";
// oxlint-disable-next-line sentry-cli/no-namespace-import -- needed for spyOn mocking
import * as fs from "node:fs";
import { isFolderInGitignore } from "../../../../src/lib/wizard/react-native/git.js";
import { showCopyPasteInstructions } from "../../../../src/lib/wizard/utils/clack/index.js";
import { clack } from "../../../../src/lib/wizard/utils/clack/prompts.js";

// Mock modules. `existsSync` is a mock that the isExpoCNG tests stub; the rest
// of `node:fs` stays real for the tests that patch files in a temp directory.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, existsSync: vi.fn() };
});
vi.mock("../../../../src/lib/wizard/react-native/git.js");
vi.mock("../../../../src/lib/wizard/utils/clack/index.js", async () => ({
  ...(await vi.importActual("../../../../src/lib/wizard/utils/clack/index.js")),
  showCopyPasteInstructions: vi.fn(),
}));

describe("expo", () => {
  const MOCK_CONFIG: RNCliSetupConfigContent = {
    url: "https://sentry.mock/",
    org: "sentry-mock",
    project: "project-mock",
    authToken: "authToken-mock",
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("addWithSentryToAppConfigJson", () => {
    test.each([
      ["sentry-expo", `["sentry-expo"]`],
      ["@sentry/react-native/expo", `["@sentry/react-native/expo"]`],
      [
        "@sentry/react-native with options",
        `[["@sentry/react-native", { "organization": "my-org" }]]`,
      ],
    ])("reports an already configured %s plugin", (_name, plugins) => {
      const appConfigJson = `{ "expo": { "plugins": ${plugins} } }`;
      expect(
        addWithSentryToAppConfigJson(appConfigJson, MOCK_CONFIG),
      ).toStrictEqual({ status: "already-configured" });
    });

    test("adds the plugin when another value only mentions its name", () => {
      const result = addWithSentryToAppConfigJson(
        `{ "expo": { "name": "sentry-expo-demo", "plugins": [] } }`,
        MOCK_CONFIG,
      );
      expect(result.status).toBe("patched");
      expect(
        JSON.parse(result.status === "patched" ? result.content : "{}"),
      ).toStrictEqual({
        expo: {
          name: "sentry-expo-demo",
          plugins: [
            [
              "@sentry/react-native/expo",
              {
                url: "https://sentry.mock/",
                organization: "sentry-mock",
                project: "project-mock",
              },
            ],
          ],
        },
      });
    });

    test("configures an @sentry/react-native array entry without options", () => {
      const result = addWithSentryToAppConfigJson(
        `{ "expo": { "plugins": [["@sentry/react-native"]] } }`,
        MOCK_CONFIG,
      );
      expect(result.status).toBe("patched");
      expect(
        JSON.parse(result.status === "patched" ? result.content : "{}"),
      ).toStrictEqual({
        expo: {
          plugins: [
            [
              "@sentry/react-native/expo",
              {
                url: "https://sentry.mock/",
                organization: "sentry-mock",
                project: "project-mock",
              },
            ],
          ],
        },
      });
    });

    test("reports an error when app.json does not parse", () => {
      expect(
        addWithSentryToAppConfigJson(`{ "expo": `, MOCK_CONFIG),
      ).toStrictEqual({ status: "error" });
    });

    test("configures the plugin entry that npx expo install added", () => {
      const appConfigJson = `{
        "expo": {
          "plugins": ["expo-router", "@sentry/react-native", "expo-font"]
        }
      }`;
      const result = addWithSentryToAppConfigJson(appConfigJson, MOCK_CONFIG);
      expect(result.status).toBe("patched");
      expect(
        JSON.parse(result.status === "patched" ? result.content : "{}"),
      ).toStrictEqual({
        expo: {
          plugins: [
            "expo-router",
            [
              "@sentry/react-native/expo",
              {
                url: "https://sentry.mock/",
                organization: "sentry-mock",
                project: "project-mock",
              },
            ],
            "expo-font",
          ],
        },
      });
    });

    test.each([
      [
        `{
          "expo": {
            "plugins": "should be an array, but it is not"
          }
        }`,
      ],
      [
        `{
          "expo": ["should be an object, but it is not"]
        }`,
      ],
    ])("do not add if plugins is not an array", (appConfigJson) => {
      expect(
        addWithSentryToAppConfigJson(appConfigJson, MOCK_CONFIG),
      ).toStrictEqual({ status: "error" });
    });

    test.each([
      [
        `{
          "expo": {
            "plugins": []
          }
        }`,
      ],
      [`{}`],
      [
        `{
          "expo": {}
        }`,
      ],
    ])("add sentry react native expo plugin configuration", (appConfigJson) => {
      const result = addWithSentryToAppConfigJson(appConfigJson, MOCK_CONFIG);
      expect(result.status).toBe("patched");
      expect(
        JSON.parse(result.status === "patched" ? result.content : "{}"),
      ).toStrictEqual({
        expo: {
          plugins: [
            [
              "@sentry/react-native/expo",
              {
                url: "https://sentry.mock/",
                organization: "sentry-mock",
                project: "project-mock",
              },
            ],
          ],
        },
      });
    });
  });

  describe("getSentryAppConfigJsonCodeSnippet", () => {
    test("nests the plugin under expo.plugins", () => {
      // Strip the diff colors so the snippet parses as JSON.
      const snippet = stripVTControlCharacters(
        getSentryAppConfigJsonCodeSnippet(MOCK_CONFIG),
      );
      expect(JSON.parse(snippet)).toStrictEqual({
        expo: {
          name: "my app",
          plugins: [
            [
              "@sentry/react-native/expo",
              {
                url: "https://sentry.mock/",
                project: "project-mock",
                organization: "sentry-mock",
              },
            ],
          ],
        },
      });
    });
  });

  describe("patchExpoAppConfig", () => {
    let dir: string;
    let cwd: string;

    beforeEach(async () => {
      const actualFs = await vi.importActual<typeof fs>("node:fs");
      vi.mocked(fs.existsSync).mockImplementation(actualFs.existsSync);
      vi.spyOn(clack.log, "info").mockImplementation(() => {});
      vi.spyOn(clack.log, "success").mockImplementation(() => {});
      vi.spyOn(clack.log, "error").mockImplementation(() => {});
      cwd = process.cwd();
      dir = fs.mkdtempSync(path.join(tmpdir(), "rn-expo-config-"));
      process.chdir(dir);
    });

    afterEach(() => {
      process.chdir(cwd);
      fs.rmSync(dir, { recursive: true, force: true });
    });

    test("adds the plugin to app.json", async () => {
      fs.writeFileSync("app.json", `{ "expo": { "name": "my app" } }`);

      await patchExpoAppConfig(MOCK_CONFIG);

      expect(JSON.parse(fs.readFileSync("app.json", "utf-8"))).toStrictEqual({
        expo: {
          name: "my app",
          plugins: [
            [
              "@sentry/react-native/expo",
              {
                url: "https://sentry.mock/",
                project: "project-mock",
                organization: "sentry-mock",
              },
            ],
          ],
        },
      });
      expect(clack.log.success).toHaveBeenCalledWith(
        expect.stringContaining("app.json"),
      );
      expect(showCopyPasteInstructions).not.toHaveBeenCalled();
    });

    test.each([
      ["@sentry/react-native/expo", `["@sentry/react-native/expo"]`],
      [
        "@sentry/react-native with options",
        `[["@sentry/react-native", { "organization": "my-org" }]]`,
      ],
    ])(
      "says an already configured %s plugin is set up, without instructions",
      async (_name, plugins) => {
        const content = `{ "expo": { "plugins": ${plugins} } }`;
        fs.writeFileSync("app.json", content);

        await patchExpoAppConfig(MOCK_CONFIG);

        expect(clack.log.info).toHaveBeenCalledWith(
          expect.stringContaining("already set up in"),
        );
        expect(clack.log.error).not.toHaveBeenCalled();
        expect(showCopyPasteInstructions).not.toHaveBeenCalled();
        expect(fs.readFileSync("app.json", "utf-8")).toBe(content);
      },
    );

    test("shows app.json instructions when app.json does not parse", async () => {
      fs.writeFileSync("app.json", `{ "expo": `);

      await patchExpoAppConfig(MOCK_CONFIG);

      expect(clack.log.error).toHaveBeenCalledWith(
        expect.stringContaining("Unable to patch"),
      );
      expect(clack.log.error).not.toHaveBeenCalledWith(
        expect.stringContaining("app.config.json"),
      );
      expect(showCopyPasteInstructions).toHaveBeenCalledWith(
        expect.objectContaining({ filename: "app.json" }),
      );
    });

    test("shows instructions for app.config.ts and leaves app.json alone", async () => {
      const appJson = `{ "expo": { "name": "my app" } }`;
      fs.writeFileSync("app.json", appJson);
      fs.writeFileSync(
        "app.config.ts",
        `export default ({ config }) => config;\n`,
      );

      await patchExpoAppConfig(MOCK_CONFIG);

      expect(fs.readFileSync("app.json", "utf-8")).toBe(appJson);
      expect(showCopyPasteInstructions).toHaveBeenCalledTimes(1);
      const [args] = vi.mocked(showCopyPasteInstructions).mock.calls[0] ?? [];
      expect(args).toMatchObject({
        filename: "app.config.ts",
        hint: expect.stringContaining("in your existing config"),
      });
      const snippet =
        args && "codeSnippet" in args
          ? stripVTControlCharacters(args.codeSnippet)
          : "";
      expect(snippet).toContain("export default {");
      expect(snippet).toContain(`"@sentry/react-native/expo",`);
      expect(snippet).toContain(`organization: "sentry-mock",`);
    });
  });

  describe("isExpoCNG", () => {
    test("returns true when neither ios nor android folders exist", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false);

      const result = await isExpoCNG();

      expect(result).toBe(true);
      // Should check for ios folder existence
      expect(fs.existsSync).toHaveBeenCalled();
      // Should not check gitignore if folders don't exist
      expect(isFolderInGitignore).not.toHaveBeenCalled();
    });

    test("returns true when only ios exists and is in gitignore (android considered ignored)", async () => {
      vi.mocked(fs.existsSync).mockImplementation((path) => path === "ios");
      vi.mocked(isFolderInGitignore).mockResolvedValue(true);

      const result = await isExpoCNG();

      expect(result).toBe(true);
      // Should only check ios since android doesn't exist (auto-resolves to true)
      expect(isFolderInGitignore).toHaveBeenCalledTimes(1);
      expect(isFolderInGitignore).toHaveBeenCalledWith("ios");
    });

    test("returns true when only android exists and is in gitignore (ios considered ignored)", async () => {
      vi.mocked(fs.existsSync).mockImplementation((path) => path === "android");
      vi.mocked(isFolderInGitignore).mockResolvedValue(true);

      const result = await isExpoCNG();

      expect(result).toBe(true);
      // Should only check android since ios doesn't exist (auto-resolves to true)
      expect(isFolderInGitignore).toHaveBeenCalledTimes(1);
      expect(isFolderInGitignore).toHaveBeenCalledWith("android");
    });

    test("returns false when only ios exists but is NOT in gitignore", async () => {
      vi.mocked(fs.existsSync).mockImplementation((path) => path === "ios");
      vi.mocked(isFolderInGitignore).mockResolvedValue(false);

      const result = await isExpoCNG();

      expect(result).toBe(false);
      expect(isFolderInGitignore).toHaveBeenCalledTimes(1);
      expect(isFolderInGitignore).toHaveBeenCalledWith("ios");
    });

    test("returns true when both folders exist AND both are in gitignore", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(isFolderInGitignore).mockResolvedValue(true);

      const result = await isExpoCNG();

      expect(result).toBe(true);
      expect(fs.existsSync).toHaveBeenCalledWith("ios");
      expect(fs.existsSync).toHaveBeenCalledWith("android");
      // Should check both folders with Promise.all
      expect(isFolderInGitignore).toHaveBeenCalledTimes(2);
      expect(isFolderInGitignore).toHaveBeenCalledWith("ios");
      expect(isFolderInGitignore).toHaveBeenCalledWith("android");
    });

    test("returns false when both folders exist BUT neither is in gitignore", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(isFolderInGitignore).mockResolvedValue(false);

      const result = await isExpoCNG();

      expect(result).toBe(false);
      expect(isFolderInGitignore).toHaveBeenCalledTimes(2);
    });

    test("returns false when both folders exist but only ios is in gitignore", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(isFolderInGitignore).mockImplementation((folder) =>
        Promise.resolve(folder === "ios"),
      );

      const result = await isExpoCNG();

      expect(result).toBe(false);
      expect(isFolderInGitignore).toHaveBeenCalledTimes(2);
    });

    test("returns false when both folders exist but only android is in gitignore", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(isFolderInGitignore).mockImplementation((folder) =>
        Promise.resolve(folder === "android"),
      );

      const result = await isExpoCNG();

      expect(result).toBe(false);
      expect(isFolderInGitignore).toHaveBeenCalledTimes(2);
    });

    test("uses Promise.all to check both folders in parallel when both exist", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(isFolderInGitignore).mockResolvedValue(true);

      await isExpoCNG();

      // Should check both folders
      expect(isFolderInGitignore).toHaveBeenCalledTimes(2);
      expect(isFolderInGitignore).toHaveBeenCalledWith("ios");
      expect(isFolderInGitignore).toHaveBeenCalledWith("android");
    });

    test("only checks existing folders", async () => {
      // Test when only ios exists
      vi.mocked(fs.existsSync).mockImplementation((path) => path === "ios");
      vi.mocked(isFolderInGitignore).mockResolvedValue(true);

      await isExpoCNG();

      expect(isFolderInGitignore).toHaveBeenCalledTimes(1);
      expect(isFolderInGitignore).toHaveBeenCalledWith("ios");

      // Reset and test when only android exists
      vi.clearAllMocks();
      vi.mocked(fs.existsSync).mockImplementation((path) => path === "android");
      vi.mocked(isFolderInGitignore).mockResolvedValue(true);

      await isExpoCNG();

      expect(isFolderInGitignore).toHaveBeenCalledTimes(1);
      expect(isFolderInGitignore).toHaveBeenCalledWith("android");

      // Reset and test when neither exists
      vi.clearAllMocks();
      vi.mocked(fs.existsSync).mockReturnValue(false);

      await isExpoCNG();

      expect(isFolderInGitignore).not.toHaveBeenCalled();
    });

    test("handles errors from isFolderInGitignore gracefully", async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(isFolderInGitignore).mockRejectedValue(
        new Error("File system error"),
      );

      const result = await isExpoCNG();

      // Should catch error and return false instead of throwing
      expect(result).toBe(false);
    });
  });
});
