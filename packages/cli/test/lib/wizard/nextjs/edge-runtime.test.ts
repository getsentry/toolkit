import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getEdgeConfigDecision } from "../../../../src/lib/wizard/nextjs/edge-runtime.js";

describe("getEdgeConfigDecision", () => {
  let projectDir: string;

  const writeProjectFile = (relativePath: string, contents = "") => {
    const filePath = path.join(projectDir, relativePath);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, contents);
  };

  beforeEach(() => {
    projectDir = mkdtempSync(path.join(tmpdir(), "nextjs-edge-"));
  });

  afterEach(() => {
    rmSync(projectDir, { recursive: true, force: true });
  });

  describe("Next.js 15 and older", () => {
    it.each([
      "15.5.0",
      "^15.0.0",
      ">=15",
      "^14.2.0",
      undefined,
      "latest",
      "canary",
    ])("always creates the edge config for next@%s", async (version) => {
      expect(await getEdgeConfigDecision(version, {}, projectDir)).toEqual({
        create: true,
        reason: "nextjs-below-16",
      });
    });
  });

  describe("Next.js 16 and later", () => {
    it.each(["16.4.1", "~16.2.0", "17.0.0-canary.1"])(
      "skips the edge config for a plain app on next@%s",
      async (version) => {
        writeProjectFile("app/page.tsx", "export default function Page() {}");

        expect(await getEdgeConfigDecision(version, {}, projectDir)).toEqual({
          create: false,
          reason: "no-edge-runtime",
        });
      },
    );

    it.each([
      "middleware.ts",
      "middleware.tsx",
      "middleware.js",
      "middleware.jsx",
      "src/middleware.ts",
    ])("creates the edge config when %s exists", async (file) => {
      writeProjectFile(file, "export function middleware() {}");

      expect(await getEdgeConfigDecision("^16.0.0", {}, projectDir)).toEqual({
        create: true,
        reason: "middleware",
      });
    });

    it("does not count proxy files, which always run on Node.js", async () => {
      writeProjectFile("proxy.ts", "export function proxy() {}");

      expect(await getEdgeConfigDecision("16.0.0", {}, projectDir)).toEqual({
        create: false,
        reason: "no-edge-runtime",
      });
    });

    it.each(["dependencies", "devDependencies"] as const)(
      "creates the edge config when @opennextjs/cloudflare is in %s",
      async (field) => {
        const packageJson = { [field]: { "@opennextjs/cloudflare": "^1.0.0" } };

        expect(
          await getEdgeConfigDecision("16.0.0", packageJson, projectDir),
        ).toEqual({ create: true, reason: "opennext" });
      },
    );
  });
});
