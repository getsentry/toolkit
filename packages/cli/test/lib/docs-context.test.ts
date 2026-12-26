import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  DOCS_CONTEXT_MANIFESTS,
  detectDocsContext,
  detectDocsContextFromReader,
} from "../../src/lib/docs-context.js";
import { TEST_TMP_DIR } from "../constants.js";

describe("detectDocsContextFromReader", () => {
  test("returns only normalized framework and language signals", async () => {
    const requested: string[] = [];
    const context = await detectDocsContextFromReader({
      async readManifest(name) {
        requested.push(name);
        if (name === "package.json") {
          return JSON.stringify({
            dependencies: { "@sentry/nextjs": "9.0.0", next: "15.0.0" },
            scripts: { secret: "not sent" },
          });
        }
        if (name === "pyproject.toml") {
          return "[project]\ndependencies = ['django']";
        }
        return;
      },
      async hasConfig(name) {
        return name === "sentry.client.config.ts";
      },
    });

    expect(context).toEqual({
      frameworks: ["django", "nextjs"],
      languages: ["javascript", "python"],
      sentryConfigured: true,
    });
    expect(requested).toEqual(DOCS_CONTEXT_MANIFESTS);
    expect(requested).not.toContain(".env");
    expect(requested).not.toContain("package-lock.json");
  });

  test("degrades to an empty context when manifests cannot be read", async () => {
    const context = await detectDocsContextFromReader({
      async readManifest() {
        throw new Error("permission denied");
      },
      async hasConfig() {
        return false;
      },
    });

    expect(context).toEqual({
      frameworks: [],
      languages: [],
      sentryConfigured: false,
    });
  });

  test("does not infer Next.js from an unrelated substring", async () => {
    const context = await detectDocsContextFromReader({
      async readManifest(name) {
        return name === "package.json"
          ? '{"description":"context"}'
          : undefined;
      },
      async hasConfig() {
        return false;
      },
    });

    expect(context.frameworks).toEqual([]);
  });

  test("continues checking remaining configs when a config check throws", async () => {
    const context = await detectDocsContextFromReader({
      async readManifest() {
        return;
      },
      async hasConfig(name) {
        if (name === "sentry.client.config.ts") {
          throw new Error("permission denied");
        }
        return name === "sentry.properties";
      },
    });

    expect(context).toEqual({
      frameworks: [],
      languages: [],
      sentryConfigured: true,
    });
  });
});

describe("detectDocsContext", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(TEST_TMP_DIR, "docs-context-test-"));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  test("detects manifests and regular Sentry config files on disk", async () => {
    await writeFile(
      join(tmpDir, "package.json"),
      JSON.stringify({ dependencies: { next: "15.0.0" } }),
    );
    await writeFile(join(tmpDir, "sentry.properties"), "defaults.org=acme\n");

    const context = await detectDocsContext(tmpDir);

    expect(context).toEqual({
      frameworks: ["nextjs"],
      languages: ["javascript"],
      sentryConfigured: true,
    });
  });

  test("does not treat directories matching Sentry config or manifest names as files", async () => {
    await mkdir(join(tmpDir, "sentry.properties"));
    await mkdir(join(tmpDir, "sentry.client.config.ts"));
    await mkdir(join(tmpDir, "package.json"));
    await writeFile(join(tmpDir, "requirements.txt"), "fastapi==0.115.0\n");

    const context = await detectDocsContext(tmpDir);

    expect(context).toEqual({
      frameworks: ["fastapi"],
      languages: ["python"],
      sentryConfigured: false,
    });
  });
});
