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
      expect(await getEdgeConfigDecision(version, projectDir)).toEqual({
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

        expect(await getEdgeConfigDecision(version, projectDir)).toEqual({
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

      expect(await getEdgeConfigDecision("^16.0.0", projectDir)).toEqual({
        create: true,
        reason: "middleware",
      });
    });

    it("does not count proxy files, which always run on Node.js", async () => {
      writeProjectFile("proxy.ts", "export function proxy() {}");

      expect(await getEdgeConfigDecision("16.0.0", projectDir)).toEqual({
        create: false,
        reason: "no-edge-runtime",
      });
    });
  });

  describe("edge routes on Next.js 16 and later", () => {
    it.each([
      ["app/api/hello/route.ts", "export const runtime = 'edge';"],
      ["src/app/page.tsx", 'export const runtime = "edge";'],
      ["app/blog/layout.tsx", "export const runtime = `edge`;"],
      ["app/opengraph-image.tsx", "export const runtime = 'edge';"],
      ["pages/api/hello.ts", "export const config = { runtime: 'edge' };"],
      [
        "pages/api/legacy.ts",
        "export const config = { runtime: 'experimental-edge' };",
      ],
      [
        "src/pages/index.tsx",
        'export const config = {\n  runtime: "experimental-edge",\n};',
      ],
    ])(
      "creates the edge config when %s sets the Edge runtime",
      async (file, contents) => {
        writeProjectFile(file, contents);

        expect(await getEdgeConfigDecision("16.0.0", projectDir)).toEqual({
          create: true,
          reason: "edge-route",
        });
      },
    );

    it.each([
      [
        "a route on the Node.js runtime",
        "app/api/hello/route.ts",
        "export const runtime = 'nodejs';",
      ],
      [
        "a Pages Router route on the Node.js runtime",
        "pages/api/hello.ts",
        "export const config = { runtime: 'nodejs' };",
      ],
      [
        "an App Router file that can't set the runtime",
        "app/components/chart.tsx",
        "export const runtime = 'edge';",
      ],
      [
        "a file outside app and pages",
        "scripts/edge.ts",
        "export const runtime = 'edge';",
      ],
      [
        "node_modules",
        "app/node_modules/lib/page.js",
        "export const runtime = 'edge';",
      ],
    ])("ignores %s", async (_name, file, contents) => {
      writeProjectFile(file, contents);

      expect(await getEdgeConfigDecision("16.0.0", projectDir)).toEqual({
        create: false,
        reason: "no-edge-runtime",
      });
    });

    it.each([
      "app/vendor/[id]/route.ts",
      "app/build/page.tsx",
      "src/app/dist/route.ts",
      "pages/out/index.tsx",
      "pages/api/coverage/report.ts",
    ])("finds an edge route in %s", async (file) => {
      writeProjectFile(file, "export const runtime = 'edge';");

      expect(await getEdgeConfigDecision("16.0.0", projectDir)).toEqual({
        create: true,
        reason: "edge-route",
      });
    });

    it("reports middleware first, without searching routes", async () => {
      writeProjectFile("middleware.ts", "export function middleware() {}");
      writeProjectFile(
        "app/api/hello/route.ts",
        "export const runtime = 'edge';",
      );

      expect(await getEdgeConfigDecision("16.0.0", projectDir)).toEqual({
        create: true,
        reason: "middleware",
      });
    });

    it("does not search routes on Next.js 15", async () => {
      writeProjectFile(
        "app/api/hello/route.ts",
        "export const runtime = 'edge';",
      );

      expect(await getEdgeConfigDecision("15.5.0", projectDir)).toEqual({
        create: true,
        reason: "nextjs-below-16",
      });
    });
  });
});
